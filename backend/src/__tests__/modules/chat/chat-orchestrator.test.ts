import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatOrchestrator } from '../../../modules/chat/chat-orchestrator.js';
import type { ILLMProvider } from '../../../domain/interfaces/index.js';
import type { RAGService } from '../../../services/rag.service.js';
import { ToolRegistry } from '../../../services/tools.service.js';
import { getIntentFallback } from '../../../modules/chat/response-policy.js';
import { CHAT_SYSTEM_PROMPT } from '../../../modules/chat/system-prompt.js';
import { logger } from '../../../infrastructure/logger/index.js';
import type { SessionMemoryService } from '../../../services/session-memory.service.js';

// --- Fixtures -----------------------------------------------------------------

const LLM_RESPONSE = {
  content: 'Respuesta del LLM',
  tokensUsed: 50,
  model: 'openai/gpt-oss-20b',
};

const RAG_HIT = {
  context: '\n\n== CONTEXTO ==\nInfo de cursos',
  sources: [{ id: '1', category: 'curso', title: 'Taller Python', content: 'Taller de Python', similarity: 0.8 }],
  maxSimilarity: 0.8,
  hit: true,
};

const RAG_MISS = { context: '', sources: [], maxSimilarity: 0, hit: false };

/** Resultado de la tool cuando la propiedad SÍ se verificó (teléfono coincide). */
const verified = (cursos: string[]) =>
  JSON.stringify({ status: 'verified', cantidad_cursos: cursos.length, cursos });

/** Resultado genérico anti-enumeración (correo inexistente O teléfono no coincide). */
const NOT_VERIFIED = JSON.stringify({ status: 'not_verified' });

// --- Suite --------------------------------------------------------------------

describe('ChatOrchestrator', () => {
  let orchestrator: ChatOrchestrator;
  let mockLLMProvider: ILLMProvider;
  let mockRAGService: RAGService;

  beforeEach(() => {
    vi.clearAllMocks();

    mockLLMProvider = {
      generateAnswer: vi.fn().mockResolvedValue(LLM_RESPONSE),
    };

    mockRAGService = {
      retrieveContext: vi.fn().mockResolvedValue(RAG_HIT),
    } as unknown as RAGService;

    // Por defecto la tool verifica con un curso; cada test puede sobreescribirlo.
    vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Taller de Python']));

    orchestrator = new ChatOrchestrator(mockLLMProvider, mockRAGService);
  });

  // ---------------------------------------------------------------------------
  describe('registration flow — gathering identity', () => {
    it('should ask the user for their email (via LLM) when no email is available', async () => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue(RAG_MISS);

      await orchestrator.process({ userMessage: 'En que cursos estoy inscrito?', conversationHistory: [] });

      expect(mockLLMProvider.generateAnswer).toHaveBeenCalledTimes(1);
      expect(ToolRegistry.prototype.executeTool).not.toHaveBeenCalled();
    });

    it('should ask for the phone (deterministically) when email is known but phone is missing', async () => {
      const result = await orchestrator.process({
        userMessage: 'En que cursos estoy inscrito?',
        conversationHistory: [{ role: 'user', text: 'Mi correo es juan@test.com' }],
      });

      // No revela cursos, no llama al LLM, y NO consulta la DB sin teléfono.
      expect(result.answer.toLowerCase()).toContain('teléfono');
      expect(mockLLMProvider.generateAnswer).not.toHaveBeenCalled();
      expect(ToolRegistry.prototype.executeTool).not.toHaveBeenCalled();
    });

    it('should NOT capture the phone from the assistant messages (e.g. the contact number)', async () => {
      const result = await orchestrator.process({
        userMessage: 'Sigo sin ver mis cursos',
        conversationHistory: [
          { role: 'user', text: 'Mi correo es juan@test.com' },
          { role: 'assistant', text: 'Puedes contactarnos al 0274-2623898 si lo necesitas.' },
        ],
      });

      // El número del asistente no debe contar como teléfono del usuario.
      expect(result.answer.toLowerCase()).toContain('teléfono');
      expect(ToolRegistry.prototype.executeTool).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  describe('registration flow — ownership verification', () => {
    it('should reveal courses and pass email+phone to the tool when both are present', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Taller A', 'Taller B']));

      const result = await orchestrator.process({
        userMessage: 'Mi correo es ana@test.com y mi telefono 04121234567',
        conversationHistory: [],
      });

      expect(result.answer).toContain('Taller A');
      expect(result.answer).toContain('Taller B');
      expect(result.answer).toContain('2 curso(s)');
      expect(mockLLMProvider.generateAnswer).not.toHaveBeenCalled();
      expect(ToolRegistry.prototype.executeTool).toHaveBeenCalledWith(
        'consultar_inscripciones',
        JSON.stringify({ email: 'ana@test.com', phone: '04121234567' })
      );
    });

    it('should gather email (history) and phone (current message) across turns', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Alfabetizacion Digital']));

      const result = await orchestrator.process({
        userMessage: '04121234567',
        conversationHistory: [{ role: 'user', text: 'Soy luis@email.com' }],
      });

      expect(result.answer).toContain('Alfabetizacion Digital');
      expect(ToolRegistry.prototype.executeTool).toHaveBeenCalledWith(
        'consultar_inscripciones',
        JSON.stringify({ email: 'luis@email.com', phone: '04121234567' })
      );
    });

    it('should NOT reveal courses again for an unrelated "estoy" message in a verified session', async () => {
      // Caso real (29/10/2026): la sesión ya tenía correo y teléfono verificados, y
      // "Estoy buscando uno de Miguel de cervantes" devolvía la lista de cursos.
      const result = await orchestrator.process({
        userMessage: 'Estoy buscando uno de Miguel de cervantes',
        conversationHistory: [
          { role: 'user', text: 'Mi correo es ana@test.com y mi telefono 04121234567' },
          { role: 'assistant', text: '¡Listo! Verifiqué tu identidad. Estás inscrito(a) en 1 curso(s): Taller de Python' },
        ],
      });

      expect(ToolRegistry.prototype.executeTool).not.toHaveBeenCalled();
      expect(mockLLMProvider.generateAnswer).toHaveBeenCalledTimes(1);
      expect(result.answer).not.toContain('Taller de Python');
    });

    it('should use the most recent phone after a failed attempt (user corrects a typo)', async () => {
      // Conversación real: primer teléfono mal escrito → not_verified → el usuario
      // manda el correcto. Antes se unían los mensajes y "0412... 0412..." se leía
      // como un solo número de 22 dígitos: se descartaba y el bot pedía el teléfono en bucle.
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Taller A']));

      const result = await orchestrator.process({
        userMessage: '04127654321',
        conversationHistory: [
          { role: 'user', text: 'verificame email' },
          { role: 'assistant', text: 'Por favor, indícame tu correo electrónico registrado.' },
          { role: 'user', text: 'ana@test.com' },
          { role: 'assistant', text: '¿Me confirmas el número de teléfono con el que te registraste?' },
          { role: 'user', text: '04121234567' },
          {
            role: 'assistant',
            text: 'No encontré inscripciones que coincidan. Contáctanos al 0274-2623898.',
          },
        ],
      });

      expect(result.answer).toContain('Taller A');
      expect(ToolRegistry.prototype.executeTool).toHaveBeenCalledWith(
        'consultar_inscripciones',
        JSON.stringify({ email: 'ana@test.com', phone: '04127654321' })
      );
    });

    it('should keep using the latest phone when the user repeats it in consecutive messages', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(NOT_VERIFIED);

      await orchestrator.process({
        userMessage: '04127654321',
        conversationHistory: [
          { role: 'user', text: 'ana@test.com' },
          { role: 'user', text: '04121234567' },
          { role: 'user', text: '04127654321' },
        ],
      });

      expect(ToolRegistry.prototype.executeTool).toHaveBeenCalledWith(
        'consultar_inscripciones',
        JSON.stringify({ email: 'ana@test.com', phone: '04127654321' })
      );
    });

    it('should fall back to an earlier phone when the latest messages have none', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Taller A']));

      await orchestrator.process({
        userMessage: 'En que cursos estoy inscrito?',
        conversationHistory: [
          { role: 'user', text: 'ana@test.com' },
          { role: 'user', text: 'mi telefono es 04121234567' },
        ],
      });

      expect(ToolRegistry.prototype.executeTool).toHaveBeenCalledWith(
        'consultar_inscripciones',
        JSON.stringify({ email: 'ana@test.com', phone: '04121234567' })
      );
    });

    it('should return a GENERIC message (no PII, no existence leak) when not verified', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(NOT_VERIFIED);

      const result = await orchestrator.process({
        userMessage: 'Mi correo es ajeno@test.com, telefono 04120000000',
        conversationHistory: [],
      });

      expect(result.answer).toContain('No encontré inscripciones que coincidan');
      // No debe filtrar el correo consultado ni afirmar que existe.
      expect(result.answer).not.toContain('ajeno@test.com');
      expect(result.answer).not.toContain('Taller');
    });

    it('should ask for the phone again if the tool reports needs_phone', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(JSON.stringify({ status: 'needs_phone' }));

      const result = await orchestrator.process({
        userMessage: 'Mi correo es ana@test.com, telefono 04121234567',
        conversationHistory: [],
      });

      expect(result.answer.toLowerCase()).toContain('teléfono');
    });

    it('should surface a generic technical error (no PII) when the tool errors', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(JSON.stringify({ error: 'Connection timeout' }));

      const result = await orchestrator.process({
        userMessage: 'Mi correo es ana@test.com, telefono 04121234567',
        conversationHistory: [],
      });

      expect(result.answer).toContain('problema técnico');
      expect(result.answer).not.toContain('ana@test.com');
      expect(result.answer).not.toContain('Connection timeout');
    });

    it('should degrade gracefully when the tool returns a non-object result', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(JSON.stringify(null));

      const result = await orchestrator.process({
        userMessage: 'Mi correo es ana@test.com, telefono 04121234567',
        conversationHistory: [],
      });

      expect(result.answer).toContain('problema técnico');
    });
  });

  // ---------------------------------------------------------------------------
  describe('logs never contain a full email (PII)', () => {
    /** Todo lo que el flujo escribió en los logs, serializado para buscar el correo. */
    const loggedText = (...spies: Array<ReturnType<typeof vi.spyOn>>) =>
      JSON.stringify(spies.flatMap((spy) => spy.mock.calls));

    it('should mask the email in every log of the registration flow', async () => {
      const infoSpy = vi.spyOn(logger, 'info');
      const warnSpy = vi.spyOn(logger, 'warn');
      const errorSpy = vi.spyOn(logger, 'error');
      // Con memoria de sesión, para cubrir también el log de "email saved".
      const sessionMemory = {
        getSessionContext: vi.fn().mockResolvedValue(null),
        saveSessionContext: vi.fn().mockResolvedValue(undefined),
      };
      const withSession = new ChatOrchestrator(
        mockLLMProvider,
        mockRAGService,
        sessionMemory as unknown as SessionMemoryService
      );

      await withSession.process({
        userMessage: 'ana.perez@test.com',
        conversationHistory: [],
        sessionId: '3f2b8c1e-5d4a-4c6b-9e7f-1a2b3c4d5e6f',
      });
      await orchestrator.process({
        userMessage: '04121234567',
        conversationHistory: [{ role: 'user', text: 'ana.perez@test.com' }],
      });

      const logged = loggedText(infoSpy, warnSpy, errorSpy);
      expect(sessionMemory.saveSessionContext).toHaveBeenCalled();
      expect(logged).not.toContain('ana.perez@test.com');
      expect(logged).toContain('a***@test.com');
    });

    it('should mask both emails when the privacy gate blocks a second one', async () => {
      const infoSpy = vi.spyOn(logger, 'info');
      const warnSpy = vi.spyOn(logger, 'warn');

      const result = await orchestrator.process({
        userMessage: 'y el de otro.correo@test.com?',
        conversationHistory: [{ role: 'user', text: 'ana.perez@test.com' }],
      });

      expect(result.answer).toContain('inicia un nuevo chat');
      // Nombra el botón del widget que abre la conversación nueva.
      expect(result.answer).toContain('«Nueva conversación»');
      const logged = loggedText(infoSpy, warnSpy);
      expect(logged).not.toContain('ana.perez@test.com');
      expect(logged).not.toContain('otro.correo@test.com');
      expect(logged).toContain('o***@test.com');
    });
  });

  // ---------------------------------------------------------------------------
  describe('email extraction and normalization', () => {
    it('should normalize the email to lowercase before calling the tool', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Taller A']));

      await orchestrator.process({
        userMessage: 'Cuales son mis cursos? mi telefono es 04121234567',
        conversationHistory: [
          { role: 'user', text: 'Mi correo es Juan@TEST.COM' },
          { role: 'assistant', text: 'Perfecto' },
        ],
      });

      expect(mockLLMProvider.generateAnswer).not.toHaveBeenCalled();
      expect(ToolRegistry.prototype.executeTool).toHaveBeenCalledWith(
        'consultar_inscripciones',
        expect.stringContaining('juan@test.com')
      );
    });

    it('should fall back to LLM (ask email) when no email is found', async () => {
      await orchestrator.process({ userMessage: 'No tengo correo', conversationHistory: [] });
      expect(mockLLMProvider.generateAnswer).toHaveBeenCalled();
    });

    it('should NOT treat an invalid email-like string as a valid email', async () => {
      await orchestrator.process({ userMessage: 'El usuario@no es valido', conversationHistory: [] });
      expect(mockLLMProvider.generateAnswer).toHaveBeenCalled();
      expect(ToolRegistry.prototype.executeTool).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  describe('verification throttle (anti brute-force)', () => {
    const makeThrottle = (allowed: boolean) => ({
      check: vi.fn().mockResolvedValue(allowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 600 }),
      recordFailure: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
    });

    it('should block (without hitting the DB) when the email is throttled', async () => {
      const throttle = makeThrottle(false);
      const orch = new ChatOrchestrator(mockLLMProvider, mockRAGService, null, null, throttle as never);

      const result = await orch.process({
        userMessage: 'Mi correo es ana@test.com, telefono 04121234567',
        conversationHistory: [],
      });

      expect(result.answer.toLowerCase()).toContain('seguridad');
      expect(throttle.check).toHaveBeenCalledWith('ana@test.com');
      expect(ToolRegistry.prototype.executeTool).not.toHaveBeenCalled();
    });

    it('should reset the counter on a successful verification', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(verified(['Taller A']));
      const throttle = makeThrottle(true);
      const orch = new ChatOrchestrator(mockLLMProvider, mockRAGService, null, null, throttle as never);

      await orch.process({
        userMessage: 'Mi correo es ana@test.com, telefono 04121234567',
        conversationHistory: [],
      });

      expect(throttle.reset).toHaveBeenCalledWith('ana@test.com');
      expect(throttle.recordFailure).not.toHaveBeenCalled();
    });

    it('should record a failure when verification does not match', async () => {
      vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(NOT_VERIFIED);
      const throttle = makeThrottle(true);
      const orch = new ChatOrchestrator(mockLLMProvider, mockRAGService, null, null, throttle as never);

      await orch.process({
        userMessage: 'Mi correo es ana@test.com, telefono 04120000000',
        conversationHistory: [],
      });

      expect(throttle.recordFailure).toHaveBeenCalledWith('ana@test.com');
      expect(throttle.reset).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  describe('conversation history inclusion (catalog)', () => {
    it('should include system message + full history + new message in the LLM call', async () => {
      const shortHistory = [
        { role: 'user' as const, text: 'User message 1' },
        { role: 'assistant' as const, text: 'Assistant message 1' },
        { role: 'user' as const, text: 'User message 2' },
        { role: 'assistant' as const, text: 'Assistant message 2' },
      ];

      await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: shortHistory });

      const calls = vi.mocked(mockLLMProvider.generateAnswer).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0][0]).toHaveLength(6);
    });

    it('should only include system message and new message when history is empty', async () => {
      await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      const calls = vi.mocked(mockLLMProvider.generateAnswer).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0][0]).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  describe('catalog flow — RAG fail-hard (RAG-03)', () => {
    it('should return the catalog fallback without calling the LLM when RAG misses', async () => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue(RAG_MISS);

      const result = await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      expect(mockRAGService.retrieveContext).toHaveBeenCalled();
      expect(mockLLMProvider.generateAnswer).not.toHaveBeenCalled();
      expect(result.answer).toBe(getIntentFallback('catalog'));
      expect(result.sources).toEqual([]);
      expect(result.tokensUsed).toBe(0);
    });

    it('should call the LLM with the retrieved sources when RAG hits', async () => {
      const result = await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      expect(mockLLMProvider.generateAnswer).toHaveBeenCalledTimes(1);
      expect(result.answer).toBe(LLM_RESPONSE.content);
      expect(result.sources).toEqual(RAG_HIT.sources);
    });
  });

  // ---------------------------------------------------------------------------
  describe('RAG context instruction (RAG-04)', () => {
    it('should not authorize answering from the model own knowledge when the context does not cover the question', async () => {
      await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      const systemPrompt = vi.mocked(mockLLMProvider.generateAnswer).mock.calls[0][0][0].content;
      const instructionAfterContext = systemPrompt.slice(systemPrompt.indexOf(RAG_HIT.context) + RAG_HIT.context.length);

      expect(systemPrompt).toContain(RAG_HIT.context);
      expect(instructionAfterContext).not.toMatch(/conocimiento institucional/i);
      expect(instructionAfterContext).toMatch(/no completes con conocimiento propio/i);
      expect(instructionAfterContext).toMatch(/canales de contacto/i);
    });

    it('should not authorize answering from the model own knowledge in the general fallback (RAG miss)', async () => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue(RAG_MISS);

      await orchestrator.process({ userMessage: 'Donde queda la sede del IBIME?', conversationHistory: [] });

      const systemPrompt = vi.mocked(mockLLMProvider.generateAnswer).mock.calls[0][0][0].content;
      const fallbackNote = systemPrompt.slice(systemPrompt.indexOf(CHAT_SYSTEM_PROMPT) + CHAT_SYSTEM_PROMPT.length);

      expect(systemPrompt).toContain(CHAT_SYSTEM_PROMPT);
      expect(fallbackNote).not.toMatch(/conocimiento institucional/i);
      expect(fallbackNote).toMatch(/no completes con conocimiento propio/i);
      expect(fallbackNote).toMatch(/canales de contacto/i);
    });
  });

  // ---------------------------------------------------------------------------
  describe('intent classification routing', () => {
    it('should route a catalog query ("que cursos tienen") to RAG', async () => {
      await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });
      expect(mockRAGService.retrieveContext).toHaveBeenCalled();
    });

    it('should route a registration query without email through the LLM (asks for email)', async () => {
      await orchestrator.process({ userMessage: 'Cuales son mis cursos?', conversationHistory: [] });
      expect(mockRAGService.retrieveContext).toHaveBeenCalled();
      expect(mockLLMProvider.generateAnswer).toHaveBeenCalled();
    });

    it('should route "como me inscribo" as a catalog intent (future action, not registration)', async () => {
      await orchestrator.process({ userMessage: 'Como me inscribo en un taller?', conversationHistory: [] });
      expect(mockRAGService.retrieveContext).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  describe('output budget and truncated answers', () => {
    const CATALOG_MSG = 'Que cursos tienen?';
    const GENERAL_MSG = 'Cual es el horario de la biblioteca?';
    const REGISTRATION_MSG = 'En que cursos estoy inscrito?';

    const llmOptions = () => vi.mocked(mockLLMProvider.generateAnswer).mock.calls[0][1];

    it.each([
      ['catalog (RAG hit)', CATALOG_MSG, true, 600],
      ['general (RAG hit)', GENERAL_MSG, true, 600],
      ['general fallback (RAG miss)', GENERAL_MSG, false, 600],
      ['registration branch B', REGISTRATION_MSG, false, 300],
    ])('should request low reasoning effort and the right budget in the %s flow', async (_flow, message, ragHit, maxTokens) => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue(
        (ragHit ? RAG_HIT : RAG_MISS) as unknown as Awaited<ReturnType<RAGService['retrieveContext']>>
      );

      await orchestrator.process({ userMessage: message, conversationHistory: [] });

      expect(mockLLMProvider.generateAnswer).toHaveBeenCalledTimes(1);
      expect(llmOptions()).toMatchObject({ reasoningEffort: 'low', maxTokens });
    });

    it('should trim a truncated answer to its last complete sentence and log a warning without message text', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({
        ...LLM_RESPONSE,
        content: 'Tenemos varios talleres de lectura disponibles. Puedes inscribirte en el de Pyth',
        finishReason: 'length',
      });

      const result = await orchestrator.process({ userMessage: CATALOG_MSG, conversationHistory: [] });

      expect(result.answer).toBe('Tenemos varios talleres de lectura disponibles.');
      const call = warnSpy.mock.calls.find((c) => c[1] === 'LLM answer truncated by max tokens');
      expect(call?.[0]).toMatchObject({
        flow: 'catalog',
        originalLength: 80,
        trimmedLength: 47,
        tokensUsed: 50,
      });
      expect(JSON.stringify(call)).not.toContain('talleres');
    });

    it('should deliver a long answer trimmed by the policy and log a warning without message text', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');
      const long = 'El Fondo Editorial publica obras de autores merideños. '.repeat(40);
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({ ...LLM_RESPONSE, content: long });

      const result = await orchestrator.process({ userMessage: CATALOG_MSG, conversationHistory: [] });

      expect(result.answer.length).toBeLessThanOrEqual(1500);
      expect(result.answer.endsWith('merideños.')).toBe(true);
      const call = warnSpy.mock.calls.find((c) => c[1] === 'ResponsePolicy trimmed long response');
      expect(call?.[0]).toMatchObject({
        intent: 'catalog',
        originalLength: long.trimEnd().length,
        trimmedLength: result.answer.length,
      });
      expect(JSON.stringify(call)).not.toContain('Fondo');
      expect(warnSpy.mock.calls.some((c) => c[1] === 'ResponsePolicy BLOCKED response')).toBe(false);
    });

    it('should end in the policy fallback when a truncated answer has no complete sentence', async () => {
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({
        ...LLM_RESPONSE,
        content: 'Puedes descargar **“Cocuyos de cristal”** en formato PDF de manera gratuita a través de la Biblioteca Digital Carmen Delia',
        finishReason: 'length',
      });

      const result = await orchestrator.process({ userMessage: CATALOG_MSG, conversationHistory: [] });

      expect(result.answer).toBe(getIntentFallback('catalog'));
    });

    it('should trim truncated answers in the general fallback flow too', async () => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue(RAG_MISS);
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({
        ...LLM_RESPONSE,
        content: 'Atendemos de lunes a viernes. El sabado abrimos has',
        finishReason: 'length',
      });

      const result = await orchestrator.process({ userMessage: GENERAL_MSG, conversationHistory: [] });

      expect(result.answer).toBe('Atendemos de lunes a viernes.');
    });

    it('should ask for the email when a truncated branch B answer has no complete sentence', async () => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue(RAG_MISS);
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({
        ...LLM_RESPONSE,
        content: 'Con gusto te ayudo a revisar tus inscripciones, solo necesito que me indiques tu',
        finishReason: 'length',
      });

      const result = await orchestrator.process({ userMessage: REGISTRATION_MSG, conversationHistory: [] });

      expect(result.answer).toBe(getIntentFallback('registration'));
    });

    it('should leave a normal (finishReason "stop") answer unchanged and not warn', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({
        ...LLM_RESPONSE,
        content: 'Tenemos varios talleres. Escribenos para mas informacion sobre el de Pyth',
        finishReason: 'stop',
      });

      const result = await orchestrator.process({ userMessage: CATALOG_MSG, conversationHistory: [] });

      expect(result.answer).toBe('Tenemos varios talleres. Escribenos para mas informacion sobre el de Pyth');
      expect(warnSpy.mock.calls.some((c) => c[1] === 'LLM answer truncated by max tokens')).toBe(false);
    });
  });

  describe('holdings claims (Fondo Editorial source flag)', () => {
    const CLAIM = 'En las bibliotecas del IBIME contamos con una amplia colección de obras de Gabriel García Márquez.';
    const source = (title: string) => ({ id: '9', category: 'servicio' as const, title, content: 'c', similarity: 0.7 });
    const ask = () => orchestrator.process({ userMessage: 'Cual es el horario de la biblioteca?', conversationHistory: [] });

    beforeEach(() => {
      vi.mocked(mockLLMProvider.generateAnswer).mockResolvedValue({ ...LLM_RESPONSE, content: CLAIM });
    });

    it('replaces the claim when no retrieved source is from the Fondo Editorial, and logs the reason', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue({
        ...RAG_HIT,
        sources: [source('Red Bibliotecaria del estado Mérida')],
      });

      const result = await ask();

      expect(result.answer).toContain('http://www.ibime.gob.ve:8000/');
      const call = warnSpy.mock.calls.find((c) => c[1] === 'ResponsePolicy BLOCKED response');
      expect(call?.[0]).toMatchObject({ reason: expect.stringContaining('Unsupported holdings claim') });
    });

    it('keeps the claim when a retrieved source is a Fondo Editorial document', async () => {
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue({
        ...RAG_HIT,
        sources: [source('Red Bibliotecaria del estado Mérida'), source('Fondo Editorial Carmen Delia Bencomo - Catálogo de libros')],
      });

      expect((await ask()).answer).toBe(CLAIM);
    });
  });

  // ---------------------------------------------------------------------------
  describe('token budgets and LLM error handling', () => {
    it('trims older conversation history once the token budget is exceeded', async () => {
      const longTurn = 'alpha beta gamma '.repeat(800);
      await orchestrator.process({
        userMessage: 'Que cursos tienen?',
        conversationHistory: [
          { role: 'user', text: `mensaje-antiguo ${longTurn}` },
          { role: 'assistant', text: `respuesta-antigua ${longTurn}` },
          { role: 'user', text: 'mensaje-reciente' },
          { role: 'assistant', text: 'respuesta-reciente' },
        ],
      });

      const sentMessages = vi.mocked(mockLLMProvider.generateAnswer).mock.calls[0][0];
      const serialized = sentMessages.map((m) => m.content).join('\n');
      expect(serialized).toContain('mensaje-reciente');
      expect(serialized).toContain('respuesta-reciente');
      expect(serialized).not.toContain('mensaje-antiguo');
    });

    it('truncates oversized RAG context to stay within the prompt token budget', async () => {
      const hugeContext = 'biblioteca merida lectura taller '.repeat(1500);
      vi.mocked(mockRAGService.retrieveContext).mockResolvedValue({
        ...RAG_HIT,
        context: hugeContext,
      } as unknown as Awaited<ReturnType<RAGService['retrieveContext']>>);

      await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      const systemMsg = vi.mocked(mockLLMProvider.generateAnswer).mock.calls[0][0][0].content;
      expect(systemMsg.length).toBeLessThan(hugeContext.length);
    });

    it('rethrows RATE_LIMIT_EXCEEDED errors so error middleware can return 429', async () => {
      vi.mocked(mockLLMProvider.generateAnswer).mockRejectedValue(
        new Error('RATE_LIMIT_EXCEEDED:15:Intenta de nuevo en 15 segundos.')
      );

      await expect(
        orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] })
      ).rejects.toThrow('RATE_LIMIT_EXCEEDED:15');
    });

    it('returns a context-length guidance message on 400 / context length errors', async () => {
      vi.mocked(mockLLMProvider.generateAnswer).mockRejectedValue({
        status: 400,
        message: 'maximum context length exceeded',
      });

      const result = await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      expect(result.answer).toContain('demasiado extensa');
      expect(result.tokensUsed).toBe(0);
    });

    it('returns a friendly wait message when the provider rejects with status 429', async () => {
      vi.mocked(mockLLMProvider.generateAnswer).mockRejectedValue({ status: 429 });

      const result = await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      expect(result.answer).toContain('muchas solicitudes');
      expect(result.tokensUsed).toBe(0);
    });

    it('falls back to the intent fallback on unexpected LLM provider errors', async () => {
      vi.mocked(mockLLMProvider.generateAnswer).mockRejectedValue(new Error('network reset'));

      const result = await orchestrator.process({ userMessage: 'Que cursos tienen?', conversationHistory: [] });

      expect(result.answer).toBe(getIntentFallback('catalog'));
      expect(result.tokensUsed).toBe(0);
    });
  });
});
