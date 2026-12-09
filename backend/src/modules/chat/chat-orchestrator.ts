/**
 * ChatOrchestrator — Deterministic routing engine for the IBIME AI assistant.
 *
 * Responsibilities:
 *   1. Classify the user's intent (via IntentClassifier — no LLM)
 *   2. Route to the correct flow:
 *      - "registration" → Direct DB tool call (LLM only used to ask for email when missing)
 *      - "catalog"      → RAG retrieval + LLM generation
 *      - "general"      → LLM generation with institutional knowledge only
 *   3. Apply ResponsePolicy as the last gate before any response reaches the user
 *   4. Emit structured observability logs
 *   5. Return a unified ChatResponse
 *
 * REGISTRATION FLOW DESIGN (critical):
 *   The LLM is NEVER allowed to produce the final answer for registration queries.
 *   When the email is known → executeTool('consultar_inscripciones') directly → format → return.
 *   When the email is unknown → LLM only asks the user for their email (no DB access).
 *   This eliminates hallucination at the source by removing the LLM from the critical path.
 */

import type { ChatResponse } from '@shared/types/domain.js';
import type { ILLMProvider, LLMMessage, LLMResponse } from '../../domain/interfaces/index.js';
import { inject, injectable } from 'tsyringe';
import { createHash } from 'crypto';
import { classifyIntent } from './intent-classifier.js';
import { isFondoEditorialTitle } from '../knowledge/fondo-editorial-seed.js';
import { applyResponsePolicy, getIntentFallback, trimToLastCompleteSentence, type ChatIntent as PolicyIntent } from './response-policy.js';
import { contextLogger } from '../../infrastructure/logger/index.js';
import { wrapChain } from '../../infrastructure/observability/tracing.js';
import { CHAT_SYSTEM_PROMPT } from './system-prompt.js';
import { ToolRegistry } from '../../services/tools.service.js';
import { CheckRegistrationTool } from '../../services/tools/check_registration.tool.js';
import type { SessionMemoryService } from '../../services/session-memory.service.js';
import type { SentimentAnalyzerService } from '../../services/sentiment-analyzer.service.js';
import type { VerificationThrottleService } from '../../services/verification-throttle.service.js';
import { maskEmail } from '../../utils/pii.util.js';
import { getEncoding } from 'js-tiktoken';

// Inicializamos el tokenizador una sola vez a nivel de módulo para eficiencia
const tokenizer = getEncoding('cl100k_base');

export interface ChatOrchestratorInput {
  userMessage: string;
  conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>;
  /** UUID estable generado por el cliente al iniciar la conversación. */
  sessionId?: string;
}

/** Enmascara un correo opcional para los logs (null se registra como null). */
const maskOptionalEmail = (email: string | null): string | null => (email === null ? null : maskEmail(email));

/** Fallback hardcoded para cuando el LLM no devuelve nada al pedir el email */
/**
 * Output budgets (max_tokens). With reasoning models the reasoning tokens count
 * against this limit, so a tight budget can be spent before the visible answer
 * starts. 600 covers the longest answer the policy admits (1500 chars ≈ 400
 * tokens) plus low-effort reasoning; Branch B only asks for the email.
 */
const RAG_FLOW_MAX_TOKENS = 600;
const BRANCH_B_MAX_TOKENS = 300;
/** Low reasoning effort: the answer is drafted from retrieved context, not deduced. */
const CHAT_REASONING_EFFORT = 'low' as const;
/** Presupuesto máximo de tokens para el historial conversacional (deja margen para system prompt, RAG y salida). */
const MAX_HISTORY_TOKENS = 3000;
/** Presupuesto máximo de tokens para el contexto RAG inyectado en el system prompt. */
const MAX_RAG_TOKENS = 4000;

const CONTEXT_LENGTH_MSG =
  'Tu consulta es demasiado extensa o la conversación ha crecido mucho. Por favor, intenta hacer una pregunta más corta o inicia una nueva conversación.';
const RATE_LIMIT_FALLBACK_MSG =
  'El asistente está recibiendo muchas solicitudes en este momento. Por favor, espera unos segundos y vuelve a intentarlo.';

/**
 * Thanks/farewell-only messages: answered without RAG or LLM (tokensUsed = 0).
 * Optional acknowledgement + thanks and/or goodbye, in either order.
 */
const FAREWELL_PATTERN =
  /^(?:(?:ok|okey|vale|listo|perfecto|excelente|genial|entendido|muy bien)\s)?(?:(?:(?:muchas|mil)\s)?gracias(?:\spor\s(?:todo|tu\sayuda|la\sayuda|la\sinformaci[oó]n))?(?:\s(?:adi[oó]s|chao|chau|bye|hasta\s(?:luego|pronto|mañana)|nos\svemos))?|(?:adi[oó]s|chao|chau|bye|hasta\s(?:luego|pronto|mañana)|nos\svemos)(?:\s(?:y\s)?(?:muchas\s)?gracias)?)$/;

const FAREWELL_RESPONSE =
  '¡Con gusto! Si necesitas algo más sobre la Red de Bibliotecas del IBIME, aquí estaré. ¡Hasta pronto!';

const ASK_FOR_EMAIL_FALLBACK =
  '¡Claro que sí! Con mucho gusto te ayudo a verificar tus inscripciones. Por favor, indícame tu correo electrónico registrado para buscarlo en nuestro sistema.';

/**
 * Solicitud determinista del teléfono como prueba de propiedad.
 * Se muestra cuando ya tenemos el correo pero falta verificar la identidad.
 */
const ASK_FOR_PHONE =
  'Para proteger tus datos personales, antes de mostrarte tus inscripciones necesito verificar tu identidad. ¿Me confirmas el número de teléfono con el que te registraste?';

/**
 * Respuesta GENÉRICA anti-enumeración. Idéntica tanto si el correo no existe como
 * si el teléfono no coincide: así nunca se revela si un correo está o no registrado.
 */
const NOT_VERIFIED_GENERIC =
  'No encontré inscripciones que coincidan con los datos proporcionados. Verifica que el correo y el teléfono sean exactamente los que usaste al registrarte. Si el problema persiste, contáctanos al 0274-2623898 o a contactoibime@gmail.com.';

/** Mensaje cuando el throttle anti fuerza-bruta bloquea temporalmente un correo. */
const THROTTLE_MSG =
  'Por seguridad hemos pausado temporalmente la verificación para este correo debido a varios intentos seguidos. Por favor intenta de nuevo en unos minutos, o contáctanos directamente al 0274-2623898 para ayudarte.';

/** Error técnico genérico — nunca expone detalles internos ni el correo consultado. */
const TECH_ERROR_MSG =
  'Tuve un problema técnico al consultar el sistema de inscripciones. Por favor intenta de nuevo en unos minutos o contáctanos al 0274-2623898.';

/**
 * Prefijo inyectado al systemPrompt cuando el usuario parece frustrado.
 * Solo afecta a los flujos que invocan el LLM (Branch B, catalog, general).
 * Branch A (DB directo) es completamente inmune a esta variable.
 */
const EMPATHY_ALERT =
  'ALERTA DE FRUSTRACIÓN: El usuario está experimentando problemas o molestia. ' +
  'Adopta un tono de máxima empatía humana, sé breve, valida su frustración de inmediato, ' +
  'y recuérdale con total cortesía que si lo prefiere puede llamarnos directamente al ' +
  '0274-2623898 para asistencia manual.\n\n';

@injectable()
export class ChatOrchestrator {
  private toolRegistry: ToolRegistry;

  constructor(
    private llmProvider: ILLMProvider,
    private ragService: typeof import('../../services/rag.service.js').RAGService extends new (...args: any[]) => infer T ? T : never,
    @inject('SessionMemoryService') private sessionMemory: SessionMemoryService | null = null,
    @inject('SentimentAnalyzerService') private sentimentAnalyzer: SentimentAnalyzerService | null = null,
    @inject('VerificationThrottleService') private verificationThrottle: VerificationThrottleService | null = null
  ) {
    this.toolRegistry = new ToolRegistry();
    this.toolRegistry.registerTool(new CheckRegistrationTool());
  }

  process = wrapChain(
    async (input: ChatOrchestratorInput, requestId?: string): Promise<ChatResponse> => {
      return this._process(input, requestId);
    },
    'ChatOrchestrator.process',
    { service: 'chat' }
  );

  private async _process(input: ChatOrchestratorInput, requestId?: string): Promise<ChatResponse> {
    const logger = contextLogger(requestId);
    const { userMessage, conversationHistory } = input;
    const startTime = Date.now();

    logger.info('ChatOrchestrator processing request', {
      userMessageLength: userMessage.length,
      historyLength: conversationHistory.length,
    });

    const { intent, confidence } = classifyIntent(userMessage);
    logger.info('Intent classified', { intent, confidence });

    const { isFrustrated, score: sentimentScore } = this.sentimentAnalyzer
      ? this.sentimentAnalyzer.analyzeMessage(userMessage)
      : { isFrustrated: false, score: 0 };

    if (isFrustrated) {
      logger.info('Sentiment: user appears frustrated', { sentimentScore });
    }

    let result: ChatResponse;
    switch (intent) {
      case 'registration':
        result = await this.handleRegistration(userMessage, conversationHistory, requestId, input.sessionId, isFrustrated);
        break;
      case 'catalog':
        result = await this.handleCatalog(userMessage, conversationHistory, requestId, isFrustrated);
        break;
      case 'general':
      default:
        result = await this.handleGeneral(userMessage, conversationHistory, requestId, isFrustrated);
        break;
    }

    const duration = Date.now() - startTime;
    logger.info('ChatOrchestrator request complete', {
      intent,
      duration,
      tokensUsed: result.tokensUsed,
      sourceCount: result.sources.length,
      answerLength: result.answer.length,
    });

    return result;
  }

  // ─── History Trimmer ─────────────────────────────────────────────────────
  /**
   * Token-aware sliding window.
   * Iterates from newest to oldest, accumulating tokens (+4 overhead per ChatML message),
   * and stops once the token budget is reached.
   */
  private trimHistory(
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    maxTokens = MAX_HISTORY_TOKENS
  ): Array<{ role: 'user' | 'assistant'; text: string }> {
    let currentTokens = 0;
    const reversedTrimmed: Array<{ role: 'user' | 'assistant'; text: string }> = [];

    for (let i = history.length - 1; i >= 0; i--) {
      const msg = history[i];
      const msgTokens = tokenizer.encode(msg.text).length + 4;
      if (currentTokens + msgTokens > maxTokens) {
        break;
      }
      currentTokens += msgTokens;
      reversedTrimmed.push(msg);
    }

    return reversedTrimmed.reverse();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // REGISTRATION FLOW
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // TWO exclusive branches — no overlap, no LLM leakage:
  //
  //   BRANCH A (email known):
  //     executeTool('consultar_inscripciones') → parse → formatRegistrationResponse → applyPolicy
  //     ↑ LLM is NEVER called. isDbBacked = true. Guardrail skipped.
  //
  //   BRANCH B (email unknown):
  //     LLM with system prompt → asks user for email → applyPolicy
  //     ↑ LLM only produces a question, never a registration claim.
  //
  // Privacy gate runs BEFORE both branches to block second-email attacks.
  // ═══════════════════════════════════════════════════════════════════════════

  private handleRegistration = wrapChain(
    async (
      userMessage: string,
      conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
      requestId?: string,
      sessionId?: string,
      isFrustrated?: boolean
    ): Promise<ChatResponse> => {
      return this._handleRegistration(userMessage, conversationHistory, requestId, sessionId, isFrustrated);
    },
    'ChatOrchestrator.handleRegistration',
    { flow: 'registration' }
  );

  private async _handleRegistration(
    userMessage: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
    requestId?: string,
    sessionId?: string,
    isFrustrated?: boolean
  ): Promise<ChatResponse> {
    const logger = contextLogger(requestId);

    // Deriva un ID de sesión estable si no lo proporcionó el cliente.
    // Usa el primer mensaje del historial como base (estable a partir del turno 2).
    const effectiveSessionId: string | null =
      sessionId ?? (conversationHistory.length > 0
        ? this.deriveSessionId(conversationHistory[0].text)
        : null);

    // ─── PRIVACY GATE ────────────────────────────────────────────────────────
    // Fuente primaria: Redis (servidor). Fuente secundaria: historial del cliente.
    // El email del servidor siempre gana sobre el del cliente (a prueba de manipulación).
    const emailInCurrentMessage = this.extractEmailFromText(userMessage);

    // Consulta Redis como fuente autoritativa
    let serverEmail: string | null = null;
    if (effectiveSessionId && this.sessionMemory) {
      const ctx = await this.sessionMemory.getSessionContext(effectiveSessionId);
      serverEmail = ctx?.firstEmail ?? null;
    }

    // Fallback: extraer del historial del cliente si Redis no tiene datos
    const firstEmailInHistory = serverEmail ?? this.extractEmailFromConversation(conversationHistory, '');

    // Los correos van enmascarados a los logs: nunca PII en claro.
    logger.info('Privacy Gate inputs', {
      effectiveSessionId,
      serverEmail: maskOptionalEmail(serverEmail),
      firstEmailInHistory: maskOptionalEmail(firstEmailInHistory),
      emailInCurrentMessage: maskOptionalEmail(emailInCurrentMessage),
    });

    if (
      firstEmailInHistory !== null &&
      emailInCurrentMessage !== null &&
      emailInCurrentMessage !== firstEmailInHistory
    ) {
      logger.warn('Privacy gate triggered: second email detected in same session', {
        firstEmail: maskEmail(firstEmailInHistory),
        newEmail: maskEmail(emailInCurrentMessage),
      });
      return this.applyPolicy(
        'Para proteger tu privacidad y procesar una nueva consulta correctamente, por favor inicia un nuevo chat con el botón «Nueva conversación» (↻) de la parte superior. ¡Estaré encantado de ayudarte con ese otro correo!',
        'registration',
        [],
        0,
        true,
        logger
      );
    }

    // Guardar email en Redis la primera vez que se captura
    if (emailInCurrentMessage && !serverEmail && effectiveSessionId && this.sessionMemory) {
      await this.sessionMemory.saveSessionContext(effectiveSessionId, {
        firstEmail: emailInCurrentMessage,
      });
      logger.info('Privacy Gate: email saved to session store', {
        sessionId: effectiveSessionId,
        email: maskEmail(emailInCurrentMessage),
      });
    }

    // Resuelve el email: servidor > cliente > mensaje actual
    const existingEmail = firstEmailInHistory ?? emailInCurrentMessage;
    logger.info('Registration flow', { hasEmail: existingEmail !== null, email: maskOptionalEmail(existingEmail) });

    // ─── BRANCH A: EMAIL KNOWN → OWNERSHIP VERIFICATION, NO LLM ─────────────
    // Antes de revelar PII exigimos el teléfono registrado (prueba de propiedad).
    // La tool es auto-protegida: nunca devuelve cursos sin un teléfono que coincida.
    if (existingEmail !== null) {
      const maskedEmail = maskEmail(existingEmail);

      // Toma el teléfono del mensaje más reciente del usuario, nunca del asistente
      // (evita capturar números que el propio bot menciona, p.ej. 0274-2623898).
      const existingPhone = this.extractPhoneFromUserMessages(conversationHistory, userMessage);

      if (existingPhone === null) {
        logger.info('BRANCH A — email conocido, falta teléfono: solicitando verificación', {
          email: maskedEmail,
        });
        return this.applyPolicy(ASK_FOR_PHONE, 'registration', [], 0, true, logger);
      }

      // Throttle anti fuerza-bruta del teléfono (por correo). Complementa el
      // rate-limit por IP del router. Fail-open si Redis no está disponible.
      if (this.verificationThrottle) {
        const throttle = await this.verificationThrottle.check(existingEmail);
        if (!throttle.allowed) {
          logger.warn('registration_verification: throttled', {
            email: maskedEmail,
            retryAfterSeconds: throttle.retryAfterSeconds,
          });
          return this.applyPolicy(THROTTLE_MSG, 'registration', [], 0, true, logger);
        }
      }

      let rawResult: string;
      try {
        rawResult = await this.toolRegistry.executeTool(
          'consultar_inscripciones',
          JSON.stringify({ email: existingEmail, phone: existingPhone })
        );
      } catch (toolExecError) {
        logger.error('registration_verification: tool execution threw', {
          email: maskedEmail,
          error: String(toolExecError),
        });
        return this.applyPolicy(TECH_ERROR_MSG, 'registration', [], 0, true, logger);
      }

      let parsed: { status?: string; cantidad_cursos?: number; cursos?: unknown; error?: string };
      try {
        parsed = JSON.parse(rawResult);
      } catch (parseError) {
        logger.error('registration_verification: failed to parse tool result', {
          email: maskedEmail,
          parseError: String(parseError),
        });
        return this.applyPolicy(TECH_ERROR_MSG, 'registration', [], 0, true, logger);
      }

      if (!parsed || typeof parsed !== 'object') {
        logger.error('registration_verification: tool returned non-object result', { email: maskedEmail });
        return this.applyPolicy(TECH_ERROR_MSG, 'registration', [], 0, true, logger);
      }

      if (parsed.error) {
        logger.error('registration_verification: tool returned error', { email: maskedEmail });
        return this.applyPolicy(TECH_ERROR_MSG, 'registration', [], 0, true, logger);
      }

      // El teléfono provisto no era suficiente (la tool aún exige uno válido).
      if (parsed.status === 'needs_phone') {
        return this.applyPolicy(ASK_FOR_PHONE, 'registration', [], 0, true, logger);
      }

      if (parsed.status === 'verified') {
        await this.verificationThrottle?.reset(existingEmail);
        logger.info('registration_verification: success', {
          email: maskedEmail,
          courseCount: parsed.cantidad_cursos,
        });
        const answer = this.formatVerifiedResponse(parsed);
        return this.applyPolicy(answer, 'registration', [], 0, true, logger);
      }

      // status === 'not_verified' (correo inexistente O teléfono no coincide →
      // tratados idénticamente). Cuenta como intento fallido para el throttle.
      await this.verificationThrottle?.recordFailure(existingEmail);
      logger.warn('registration_verification: not_verified', { email: maskedEmail });
      return this.applyPolicy(NOT_VERIFIED_GENERIC, 'registration', [], 0, true, logger);
    }

    // ─── BRANCH B: EMAIL UNKNOWN → LLM asks user for email ──────────────────
    logger.info('BRANCH B — no email found, LLM will ask user for email');

    const ragResult = await this.ragService.retrieveContext(userMessage, { matchCount: 5 }, requestId);
    // Branch B: solo cuando el LLM habla (pedir email). Empathy prefix aplica aquí.
    const safeRagContext = this.truncateRagContext(ragResult.context);
    return this.runLlmFlow({
      userMessage,
      conversationHistory,
      promptSuffix: this.formatRagContextForPrompt(safeRagContext),
      intent: 'registration',
      flow: 'registration',
      sources: ragResult.sources,
      llmOptions: { temperature: 0.2, maxTokens: BRANCH_B_MAX_TOKENS, reasoningEffort: CHAT_REASONING_EFFORT },
      fallbackAnswer: ASK_FOR_EMAIL_FALLBACK,
      isFrustrated,
      requestId,
      logger,
    });
  }

  // ─── CATALOG FLOW ───────────────────────────────────────────────────────
  private handleCatalog = wrapChain(
    async (
      userMessage: string,
      conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
      requestId?: string,
      isFrustrated?: boolean
    ): Promise<ChatResponse> => {
      return this._handleCatalog(userMessage, conversationHistory, requestId, isFrustrated);
    },
    'ChatOrchestrator.handleCatalog',
    { flow: 'catalog' }
  );

  private async _handleCatalog(
    userMessage: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
    requestId?: string,
    isFrustrated?: boolean
  ): Promise<ChatResponse> {
    const logger = contextLogger(requestId);

    const ragResult = await this.ragService.retrieveContext(userMessage, { matchCount: 5 }, requestId);
    logger.info('Catalog flow RAG result', {
      hit: ragResult.hit,
      maxSimilarity: ragResult.maxSimilarity,
      sourceCount: ragResult.sources.length,
    });

    // Fail-hard: sin contexto recuperado el LLM solo podría inventar cursos o libros,
    // y una invención plausible pasa la ResponsePolicy. Respuesta determinista.
    if (!ragResult.hit) {
      logger.info('RAG miss (fail-hard) — returning catalog fallback without LLM call');
      return { answer: getIntentFallback('catalog'), sources: [], tokensUsed: 0 };
    }

    const safeRagContext = this.truncateRagContext(ragResult.context);
    return this.runLlmFlow({
      userMessage,
      conversationHistory,
      promptSuffix: this.formatRagContextForPrompt(safeRagContext),
      intent: 'catalog',
      flow: 'catalog',
      sources: ragResult.sources,
      llmOptions: { temperature: 0.3, maxTokens: RAG_FLOW_MAX_TOKENS, reasoningEffort: CHAT_REASONING_EFFORT },
      isFrustrated,
      requestId,
      logger,
    });
  }

  // ─── GENERAL FLOW ───────────────────────────────────────────────────────
  private handleGeneral = wrapChain(
    async (
      userMessage: string,
      conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
      requestId?: string,
      isFrustrated?: boolean
    ): Promise<ChatResponse> => {
      return this._handleGeneral(userMessage, conversationHistory, requestId, isFrustrated);
    },
    'ChatOrchestrator.handleGeneral',
    { flow: 'general' }
  );

  private async _handleGeneral(
    userMessage: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
    requestId?: string,
    isFrustrated?: boolean
  ): Promise<ChatResponse> {
    const logger = contextLogger(requestId);

    if (this.isGreeting(userMessage)) {
      logger.info('Detected greeting — using deterministic response');
      return { answer: this.getGreetingResponse(userMessage), sources: [], tokensUsed: 0 };
    }

    if (this.isFarewell(userMessage)) {
      logger.info('Detected farewell — using deterministic response');
      return { answer: FAREWELL_RESPONSE, sources: [], tokensUsed: 0 };
    }

    const ragResult = await this.ragService.retrieveContext(userMessage, { matchCount: 5 }, requestId);
    logger.info('General flow RAG result', {
      hit: ragResult.hit,
      maxSimilarity: ragResult.maxSimilarity,
      sourceCount: ragResult.sources.length,
    });

    if (!ragResult.hit) {
      logger.info('RAG miss (fail-hard) — using fallback LLM call');
      return this.handleGeneralFallback(userMessage, conversationHistory, requestId, isFrustrated);
    }

    const safeRagContext = this.truncateRagContext(ragResult.context);
    return this.runLlmFlow({
      userMessage,
      conversationHistory,
      promptSuffix: this.formatRagContextForPrompt(safeRagContext),
      intent: 'general',
      flow: 'general',
      sources: ragResult.sources,
      llmOptions: { temperature: 0.3, maxTokens: RAG_FLOW_MAX_TOKENS, reasoningEffort: CHAT_REASONING_EFFORT },
      isFrustrated,
      requestId,
      logger,
    });
  }

  // ─── GENERAL FALLBACK ───────────────────────────────────────────────────
  private handleGeneralFallback = wrapChain(
    async (
      userMessage: string,
      conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
      requestId?: string,
      isFrustrated?: boolean
    ): Promise<ChatResponse> => {
      return this._handleGeneralFallback(userMessage, conversationHistory, requestId, isFrustrated);
    },
    'ChatOrchestrator.handleGeneralFallback',
    { flow: 'general-fallback' }
  );

  private async _handleGeneralFallback(
    userMessage: string,
    conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>,
    requestId?: string,
    isFrustrated?: boolean
  ): Promise<ChatResponse> {
    const logger = contextLogger(requestId);
    logger.info('Using general fallback (no RAG context)');

    return this.runLlmFlow({
      userMessage,
      conversationHistory,
      promptSuffix:
        '\n\nNota: No se encontró información específica en la base de conocimientos para esta consulta. Responde solo con los datos institucionales de este prompt; si no cubren la pregunta, no completes con conocimiento propio: indícalo amablemente y deriva a los canales de contacto indicados arriba.',
      intent: 'general',
      flow: 'general-fallback',
      sources: [],
      llmOptions: { temperature: 0.3, maxTokens: RAG_FLOW_MAX_TOKENS, reasoningEffort: CHAT_REASONING_EFFORT },
      isFrustrated,
      requestId,
      logger,
    });
  }

  /**
   * Executes an LLM-backed chat flow with token-trimmed history, standardized
   * error handling, truncation recovery, and ResponsePolicy validation.
   */
  private async runLlmFlow(params: {
    userMessage: string;
    conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>;
    promptSuffix: string;
    intent: PolicyIntent;
    flow: string;
    sources: ChatResponse['sources'];
    llmOptions: { temperature: number; maxTokens: number; reasoningEffort: typeof CHAT_REASONING_EFFORT };
    fallbackAnswer?: string;
    isFrustrated?: boolean;
    requestId?: string;
    logger: ReturnType<typeof contextLogger>;
  }): Promise<ChatResponse> {
    const {
      userMessage,
      conversationHistory,
      promptSuffix,
      intent,
      flow,
      sources,
      llmOptions,
      fallbackAnswer,
      isFrustrated,
      requestId,
      logger,
    } = params;

    const empathyPrefix = isFrustrated ? EMPATHY_ALERT : '';
    const systemPrompt = empathyPrefix + CHAT_SYSTEM_PROMPT + promptSuffix;
    const trimmedHistory = this.trimHistory(conversationHistory);

    const messages: LLMMessage[] = [
      { role: 'system', content: systemPrompt },
      ...trimmedHistory.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.text,
      })),
      { role: 'user', content: userMessage },
    ];

    let response: LLMResponse;
    try {
      response = await this.llmProvider.generateAnswer(messages, llmOptions, requestId);
    } catch (llmError: unknown) {
      if (llmError instanceof Error && llmError.message.startsWith('RATE_LIMIT_EXCEEDED:')) {
        throw llmError;
      }

      logger.error('LLM Provider Error', { flow, error: String(llmError), requestId });

      const errObj = llmError as { message?: string; status?: number } | null;
      const errMsg = errObj?.message ?? '';
      const errStatus = errObj?.status;

      if (errMsg.includes('context length') || errStatus === 400) {
        return this.applyPolicy(CONTEXT_LENGTH_MSG, intent, [], 0, false, logger);
      }
      if (errStatus === 429) {
        return this.applyPolicy(RATE_LIMIT_FALLBACK_MSG, intent, [], 0, false, logger);
      }
      return this.applyPolicy(fallbackAnswer ?? getIntentFallback(intent), intent, [], 0, false, logger);
    }

    const answer = this.trimIfTruncated(response, flow, logger) || (fallbackAnswer ?? '');
    return this.applyPolicy(answer, intent, sources, response.tokensUsed, false, logger);
  }

  // ─── Truncation handling ────────────────────────────────────────────────
  /**
   * Returns the LLM answer text. If the provider stopped at the token limit
   * (finishReason 'length') the answer is cut mid-sentence: keep it only up to
   * its last complete sentence (possibly '', which the ResponsePolicy then
   * replaces with its per-intent fallback). Logs sizes only, never the text.
   */
  private trimIfTruncated(
    response: LLMResponse,
    flow: string,
    logger: ReturnType<typeof contextLogger>
  ): string {
    const answer = response.content || '';
    if (response.finishReason !== 'length') return answer;

    const trimmed = trimToLastCompleteSentence(answer);
    logger.warn('LLM answer truncated by max tokens', {
      flow,
      originalLength: answer.length,
      trimmedLength: trimmed.length,
      tokensUsed: response.tokensUsed,
    });
    return trimmed;
  }

  // ─── ResponsePolicy wrapper ─────────────────────────────────────────────
  private applyPolicy(
    answer: string,
    intent: PolicyIntent,
    sources: ChatResponse['sources'],
    tokensUsed: number,
    isDbBacked: boolean,
    logger: ReturnType<typeof contextLogger>
  ): ChatResponse {
    const policyResult = applyResponsePolicy(answer, intent, isDbBacked, {
      hasFondoEditorialSource: sources.some((s) => isFondoEditorialTitle(s?.title)),
    });

    if (!policyResult.valid) {
      logger.warn('ResponsePolicy BLOCKED response', {
        intent,
        isDbBacked,
        reason: policyResult.reason,
        originalSnippet: answer.substring(0, 100),
      });
    }

    if (policyResult.trimmedFrom !== undefined) {
      logger.warn('ResponsePolicy trimmed long response', {
        intent,
        originalLength: policyResult.trimmedFrom,
        trimmedLength: policyResult.answer.length,
      });
    }

    return { answer: policyResult.answer, sources, tokensUsed };
  }

  // ─── Helpers ────────────────────────────────────────────────────────────

  /**
   * Extrae el primer email válido de un string arbitrario.
   */
  private extractEmailFromText(text: string): string | null {
    if (!text || text.trim() === '') return null;
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi;
    const validationRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/i;
    const matches = text.match(emailRegex);
    if (!matches) return null;
    const candidate = matches[0].toLowerCase().trim();
    return validationRegex.test(candidate) ? candidate : null;
  }

  /**
   * Extrae el primer email del historial + (opcionalmente) del mensaje actual.
   * Si currentMessage es '' (vacío), sólo analiza el historial.
   *
   * IMPORTANTE: solo considera mensajes del USUARIO. Los mensajes del asistente
   * contienen correos institucionales (contactoibime@gmail.com) que no deben
   * confundirse con el correo que el usuario provee.
   */
  private extractEmailFromConversation(
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    currentMessage: string
  ): string | null {
    const allText = this.collectUserText(history, currentMessage);
    return this.extractEmailFromText(allText);
  }

  /** Une el texto de los mensajes del usuario (historial + mensaje actual). */
  private collectUserText(
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    currentMessage: string
  ): string {
    const userTexts = history.filter((m) => m.role === 'user').map((m) => m.text);
    if (currentMessage.trim() !== '') userTexts.push(currentMessage);
    return userTexts.join(' ');
  }

  /**
   * Extrae el primer teléfono plausible (7-15 dígitos) de un texto, ignorando
   * los dígitos que pertenezcan a correos. Devuelve la subcadena original (la
   * normalización para comparar se hace en la capa de verificación).
   */
  private extractPhoneFromText(text: string): string | null {
    if (!text || text.trim() === '') return null;
    // Quita correos para no confundir sus dígitos con un teléfono.
    const withoutEmails = text.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi, ' ');
    const candidates = withoutEmails.match(/\+?\d[\d\s().-]{5,}\d/g);
    if (!candidates) return null;
    for (const candidate of candidates) {
      const digits = candidate.replace(/\D/g, '');
      if (digits.length >= 7 && digits.length <= 15) return candidate.trim();
    }
    return null;
  }

  /**
   * Extrae el teléfono del mensaje del usuario más reciente que tenga uno (nunca
   * del asistente), para que el usuario pueda corregir un número mal escrito.
   * Cada mensaje se revisa por separado: unidos en un solo texto, dos teléfonos
   * seguidos ("0412... 0412...") se leían como un único número de más de 15
   * dígitos, se descartaban y el bot pedía el teléfono en bucle.
   */
  private extractPhoneFromUserMessages(
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    currentMessage: string
  ): string | null {
    const userTexts = history.filter((m) => m.role === 'user').map((m) => m.text);
    userTexts.push(currentMessage);
    for (let i = userTexts.length - 1; i >= 0; i--) {
      const phone = this.extractPhoneFromText(userTexts[i]);
      if (phone !== null) return phone;
    }
    return null;
  }


  /**
   * Deriva un sessionId estable a partir del primer mensaje del usuario.
   * Usado como fallback cuando el frontend no envía un UUID de sesión.
   * NO es criptográficamente seguro — solo es un identificador estable de conversación.
   */
  private deriveSessionId(firstUserMessage: string): string {
    return createHash('sha256')
      .update(firstUserMessage.slice(0, 200))
      .digest('hex')
      .slice(0, 24);
  }

  private isGreeting(message: string): boolean {
    const normalized = message.toLowerCase().trim();
    return (
      /^(hola|buenos|buenas|hey|saludos|qué tal|que tal|hi|buen día|buen dia)$/i.test(normalized) ||
      /^(hola|buenos|buenas|hey|saludos)\s/i.test(normalized)
    );
  }

  /**
   * Mensaje que es SOLO agradecimiento o despedida ("gracias", "ok, muchas gracias",
   * "chao"). Se ancla al mensaje completo: si trae algo más ("gracias, ¿y el horario?")
   * sigue por RAG + LLM.
   */
  private isFarewell(message: string): boolean {
    const normalized = message
      .toLowerCase()
      .replace(/[¡!¿?.,;:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return FAREWELL_PATTERN.test(normalized);
  }

  private getGreetingResponse(message: string): string {
    const normalized = message.toLowerCase().trim();
    if (/\bnoche/i.test(normalized)) return '¡Buenas noches! Soy el Asistente IBIME. ¿En qué puedo ayudarte?';
    if (/\btarde/i.test(normalized)) return '¡Buenas tardes! Soy el Asistente IBIME. ¿En qué puedo ayudarte?';
    return '¡Hola! Soy el Asistente IBIME. ¿En qué puedo ayudarte hoy? Puedes preguntarme sobre nuestros servicios, horarios, talleres o información institucional.';
  }

  private formatRagContextForPrompt(ragContext: string): string {
    if (!ragContext || ragContext.trim() === '') return '';
    // Instrucción cerrada: sin fuentes que cubran la pregunta, derivar a contacto en
    // lugar de completar con conocimiento paramétrico del modelo.
    return `\n\n${ragContext}\n\nUtiliza la información anterior como referencia para responder con precisión. Si ni esta información ni los datos institucionales de este prompt responden la pregunta del usuario, no completes con conocimiento propio: dilo con honestidad y deriva a los canales de contacto indicados arriba.`;
  }

  /**
   * Truncates retrieved RAG context to a maximum token budget so system prompt +
   * context + conversation history fit within the LLM context window.
   */
  private truncateRagContext(context: string, maxTokens = MAX_RAG_TOKENS): string {
    if (!context || context.trim() === '') return '';

    const tokens = tokenizer.encode(context);
    if (tokens.length <= maxTokens) return context;

    return tokenizer.decode(tokens.slice(0, maxTokens));
  }

  /**
   * Formatea la respuesta de una verificación EXITOSA (identidad ya probada por
   * teléfono). Solo se invoca con status 'verified', por lo que asume que hay
   * registros; si por inconsistencia de datos no hay cursos legibles, degrada con
   * gracia sin afirmar nada falso.
   */
  private formatVerifiedResponse(result: { cantidad_cursos?: number; cursos?: unknown }): string {
    const cursos = Array.isArray(result.cursos)
      ? (result.cursos as unknown[]).filter((c): c is string => typeof c === 'string' && c.trim() !== '')
      : [];

    if (cursos.length === 0) {
      return 'Verifiqué tu identidad correctamente, pero no pude obtener el detalle de tus cursos en este momento. Por favor contáctanos al 0274-2623898 para ayudarte directamente.';
    }

    const cantidad = result.cantidad_cursos ?? cursos.length;
    const courseList = cursos.map((c) => `• ${c.trim()}`).join('\n');
    return `¡Listo! Verifiqué tu identidad. Estás inscrito(a) en ${cantidad} curso(s):\n${courseList}\n\n¿Hay algo más en lo que pueda ayudarte?`;
  }
}
