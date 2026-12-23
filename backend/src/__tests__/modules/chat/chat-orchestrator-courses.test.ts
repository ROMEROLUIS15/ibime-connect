import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Course } from '@shared/types/domain.js';
import { ChatOrchestrator } from '../../../modules/chat/chat-orchestrator.js';
import { CourseService } from '../../../services/course.service.js';
import { ToolRegistry } from '../../../services/tools.service.js';
import { getIntentFallback } from '../../../modules/chat/response-policy.js';
import { logger } from '../../../infrastructure/logger/index.js';
import type { ILLMProvider } from '../../../domain/interfaces/index.js';
import type { RAGService } from '../../../services/rag.service.js';

const BRAILLE: Course = {
  id: '1',
  title: 'Taller Método Braille: El Braille y la comunicación táctil',
  description: null,
  location: 'Biblioteca Central',
  imageUrl: null,
  startDate: '2099-01-08T13:00:00Z',
  endDate: '2099-02-05T16:00:00Z',
};

const RAG_HIT = {
  context: '\n\n== CONTEXTO ==\nInfo',
  sources: [{ id: '1', category: 'curso', title: 'Doc', content: 'c', similarity: 0.8 }],
  maxSimilarity: 0.8,
  hit: true,
};
const RAG_MISS = { context: '', sources: [], maxSimilarity: 0, hit: false };

describe('ChatOrchestrator — preguntas sobre cursos', () => {
  let llm: ILLMProvider;
  let rag: RAGService;
  let orchestrator: ChatOrchestrator;

  const ask = (userMessage: string) => orchestrator.process({ userMessage, conversationHistory: [] });
  const ragReturns = (value: unknown) =>
    vi.mocked(rag.retrieveContext).mockResolvedValue(value as Awaited<ReturnType<RAGService['retrieveContext']>>);

  beforeEach(() => {
    vi.restoreAllMocks();
    llm = { generateAnswer: vi.fn().mockResolvedValue({ content: 'Respuesta del LLM', tokensUsed: 50, model: 'm' }) };
    rag = { retrieveContext: vi.fn() } as unknown as RAGService;
    ragReturns(RAG_HIT);
    vi.spyOn(CourseService, 'listActive').mockResolvedValue([BRAILLE]);
    vi.spyOn(ToolRegistry.prototype, 'executeTool').mockResolvedValue(JSON.stringify({ status: 'not_verified' }));
    orchestrator = new ChatOrchestrator(llm, rag);
  });

  it.each([
    '¿Qué cursos tienen?',
    'Quiero inscribirme en un curso',
    '¿Cuándo empieza el taller de Braille?',
    'Hola, ¿qué talleres hay?',
  ])('responde desde la tabla, sin RAG ni LLM: %s', async (message) => {
    const result = await ask(message);

    expect(result.answer).toContain(BRAILLE.title);
    expect(result.sources).toEqual([]);
    expect(result.tokensUsed).toBe(0);
    expect(rag.retrieveContext).not.toHaveBeenCalled();
    expect(llm.generateAnswer).not.toHaveBeenCalled();
  });

  it('consulta la tabla en cada pregunta (sin caché)', async () => {
    await ask('¿Qué cursos tienen?');
    vi.mocked(CourseService.listActive).mockResolvedValue([{ ...BRAILLE, title: 'Taller recién publicado' }]);

    expect((await ask('¿Qué cursos tienen?')).answer).toContain('Taller recién publicado');
  });

  it.each(['¿Qué cursos tienen?', 'cursos de computación'])(
    'si la base falla devuelve el texto de contacto y avisa en el log: %s',
    async (message) => {
      const warn = vi.spyOn(logger, 'warn');
      vi.mocked(CourseService.listActive).mockRejectedValue(new Error('db caída'));

      const result = await ask(message);

      expect(result).toEqual({ answer: getIntentFallback('catalog'), sources: [], tokensUsed: 0 });
      expect(warn.mock.calls.some((c) => c[1] === 'Course lookup failed')).toBe(true);
    }
  );

  it.each([
    ['catálogo', 'cursos de computación'],
    ['general', '¿Los eventos culturales son gratis?'],
  ])('tema sin curso con acierto del RAG (flujo %s): responde el LLM', async (_flow, message) => {
    const result = await ask(message);

    expect(result.answer).toBe('Respuesta del LLM');
    expect(result.sources).toEqual(RAG_HIT.sources);
  });

  it.each([
    ['catálogo', 'cursos de computación'],
    ['general', '¿Los eventos culturales son gratis?'],
  ])('tema sin curso sin acierto del RAG (flujo %s): lista viva, sin LLM', async (_flow, message) => {
    ragReturns(RAG_MISS);

    const result = await ask(message);

    expect(result.answer).toContain('No tengo información publicada sobre ese tema');
    expect(result.answer).toContain(BRAILLE.title);
    expect(result.sources).toEqual([]);
    expect(result.tokensUsed).toBe(0);
    expect(llm.generateAnswer).not.toHaveBeenCalled();
  });

  it.each([
    '¿Estoy inscrito en el taller de Braille?',
    'Quiero ver mis cursos',
    'Quiero inscribirme en un curso, mi correo es ana@test.com',
    'curso de braille, mi teléfono es 04121234567 y mi correo ana@test.com',
    '04121234567',
    '¿Dónde consulto el catálogo?',
    '¿Tienen libros sobre talleres?',
    '¿Cómo me inscribo en la biblioteca?',
    '¿Qué publica el Fondo Editorial?',
    'Hola',
    '¿Cuál es el horario?',
  ])('no toca la tabla de cursos: %s', async (message) => {
    await ask(message);
    expect(CourseService.listActive).not.toHaveBeenCalled();
  });
});
