import { describe, it, expect } from 'vitest';
import { chatRequestSchema } from '@shared/validators/schemas.js';
import { applyResponsePolicy } from '../../modules/chat/response-policy.js';

/**
 * El widget reenvía cada respuesta del asistente dentro del historial. Si el
 * servidor acepta menos de lo que responde, una respuesta larga bloquea la
 * conversación con 400 en los mensajes siguientes.
 */
const withHistory = (text: string) =>
  chatRequestSchema.safeParse({
    userMessage: '¿Y los sábados?',
    conversationHistory: [{ role: 'assistant', text }],
  });

describe('límite de largo entre la respuesta del chat y el historial', () => {
  it('acepta en el historial la respuesta más larga que el chat puede dar', () => {
    const longest = `${'a'.repeat(1499)}.`;
    const { answer, valid } = applyResponsePolicy(longest, 'general', false);

    expect(valid).toBe(true);
    expect(answer).toHaveLength(1500);
    expect(withHistory(answer).success).toBe(true);
  });

  it('acepta una respuesta que el chat recortó por ser demasiado larga', () => {
    const { answer } = applyResponsePolicy('El IBIME atiende al público. '.repeat(80), 'general', false);

    expect(answer.length).toBeGreaterThan(1000);
    expect(withHistory(answer).success).toBe(true);
  });

  it('sigue rechazando textos más largos que cualquier respuesta del chat', () => {
    expect(withHistory('a'.repeat(1501)).success).toBe(false);
  });
});
