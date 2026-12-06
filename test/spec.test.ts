import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSpec, readSpec, resolveRoleSetting, validateSpec } from '../src/spec.js';

const YAML = `
review-limit: 2
budget:
  AI.CODER:
    max-turns: 20
  AI.CODER.SENIOR:
    max-turns: 8
context:
  AI.ANALYST: [knowledge/gi/schema.md]
`;

describe('parseSpec', () => {
  it('парсит YAML в конфиг', () => {
    const c = parseSpec(YAML);
    expect(c.reviewLimit).toBe(2);
    expect(c.budget?.['AI.CODER'].maxTurns).toBe(20);
    expect(c.context?.['AI.ANALYST']).toEqual(['knowledge/gi/schema.md']);
  });

  it('пустой YAML — пустой конфиг', () => {
    expect(parseSpec('')).toEqual({});
  });

  it('без reviewLimit — поле отсутствует', () => {
    expect(parseSpec('budget: {}\n').reviewLimit).toBeUndefined();
  });

  it('неизвестный ключ верхнего уровня (опечатка) — бросает', () => {
    expect(() => parseSpec('reviewlimit: 2\n')).toThrow('неизвестный ключ "reviewlimit"');
  });

  it('неверный тип скалярных полей отклоняется на парсинге', () => {
    expect(() => parseSpec('review-limit: "2"\n')).toThrow(/review-limit/);
    expect(() => parseSpec('fix-mode: true\n')).toThrow(/fix-mode/);
    expect(() => parseSpec('fix-reference: "yes"\n')).toThrow(/fix-reference/);
  });

  it('budget без значения (null) — parseSpec бросает', () => {
    expect(() => parseSpec('budget:\n  AI.CODER:\n')).toThrow('budget.AI.CODER должен быть объектом');
  });

  it('budget.maxTurns не число — parseSpec бросает', () => {
    expect(() => parseSpec('budget:\n  AI.CODER:\n    max-turns: many\n')).toThrow(/max-turns/);
  });

  it('budget: неизвестный вложенный ключ — parseSpec бросает', () => {
    expect(() => parseSpec('budget:\n  AI.CODER:\n    tokens: 5\n')).toThrow('budget.AI.CODER: неизвестный ключ "tokens"');
  });

  it('context не массив строк — parseSpec бросает', () => {
    expect(() => parseSpec('context:\n  AI.CODER: [1]\n')).toThrow('context.AI.CODER должен быть массивом строк');
  });
});

describe('validateSpec', () => {
  it('валидный конфиг — без ошибок', () => {
    expect(validateSpec(parseSpec(YAML))).toEqual([]);
  });

  it('невалидная нотация роли в budget', () => {
    const errs = validateSpec({ budget: { BAD: {} } });
    expect(errs).toEqual([
      { path: 'budget.BAD', error: 'invalid role notation: "BAD" (expect KIND.FUNC[.INSTANCE])' },
    ]);
  });

  it('невалидная нотация роли в context', () => {
    const errs = validateSpec({ context: { BAD: [] } });
    expect(errs).toEqual([
      { path: 'context.BAD', error: 'invalid role notation: "BAD" (expect KIND.FUNC[.INSTANCE])' },
    ]);
  });

  it('нецелый reviewLimit', () => {
    const errs = validateSpec({ reviewLimit: -1 });
    expect(errs).toEqual([
      { path: 'reviewLimit', error: 'must be a non-negative integer, got -1' },
    ]);
  });

  it('context не массив строк — ошибка', () => {
    const errs = validateSpec({ context: { 'AI.CODER': [1] as unknown as string[] } });
    expect(errs).toEqual([{ path: 'context.AI.CODER', error: 'must be an array of strings' }]);
  });

  it('budget.maxTurns не целое — ошибка', () => {
    const errs = validateSpec({ budget: { 'AI.CODER': { maxTurns: 'many' as unknown as number } } });
    expect(errs).toEqual([{ path: 'budget.AI.CODER.maxTurns', error: 'must be a positive integer' }]);
  });
});

describe('resolveRoleSetting', () => {
  const map = { 'AI.CODER': { maxTurns: 20 }, 'AI.CODER.SENIOR': { maxTurns: 8 } };

  it('точный INSTANCE побеждает', () => {
    expect(resolveRoleSetting(map, 'AI.CODER.SENIOR')).toEqual({ maxTurns: 8 });
  });

  it('INSTANCE без записи наследует FUNC', () => {
    expect(resolveRoleSetting(map, 'AI.CODER.JUNIOR')).toEqual({ maxTurns: 20 });
  });

  it('точный FUNC', () => {
    expect(resolveRoleSetting(map, 'AI.CODER')).toEqual({ maxTurns: 20 });
  });

  it('роли нет — undefined', () => {
    expect(resolveRoleSetting(map, 'AI.WRITER')).toBeUndefined();
  });

  it('пустая карта — undefined', () => {
    expect(resolveRoleSetting(undefined, 'AI.CODER')).toBeUndefined();
  });
});

describe('readSpec', () => {
  it('читает файл', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fd-spec-'));
    const p = join(dir, 'fd.spec.yaml');
    await writeFile(p, 'review-limit: 1\nbudget: {}\n');
    expect((await readSpec(p)).reviewLimit).toBe(1);
  });
});
