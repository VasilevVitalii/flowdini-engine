import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

/** Лимит tool-calling ходов роли за шаг (`budget.<роль>` в fd.spec.yaml). */
export interface TFdBudgetSpec {
  maxTurns?: number;
}

/** Контракт исполнения проекта (один на проект): оси цикла + лимиты/контекст по ролям. */
export interface TFdSpecConfig {
  /** Порог итераций REVIEW→FIX: после него в `REVIEW` первым идёт `## Q` к HUMAN.CODER. `0` — гейт с первого REVIEW. Не задан — гейт выключен. */
  reviewLimit?: number;
  /** Режим обработки замечаний REVIEW: `item` — отдельный FIX-раздел на каждое замечание (заголовок и свойства формирует хост; по умолчанию); `bulk` — один FIX на все замечания. */
  fixMode?: 'bulk' | 'item';
  /** При `fixMode: item`: подавать кодеру справку — предыдущие пункты этого REVIEW и ответы кодера на них. */
  fixReference?: boolean;
  /** Лимиты исполнения по ролям (ключ `FUNC[.INSTANCE]`); `INSTANCE` наследует `FUNC`. */
  budget?: Record<string, TFdBudgetSpec>;
  /** Обязательный минимум контекста роли (файлы vault); `INSTANCE` наследует `FUNC`. */
  context?: Record<string, string[]>;
}

/** Ошибка валидации SPEC. */
export interface TFdSpecError {
  /** Путь к полю (пустая строка — корень конфига). */
  path: string;
  error: string;
}

/** Нотация роли: `KIND.FUNC[.INSTANCE]` (2–3 сегмента). */
const ROLE_RE = /^(AI|HUMAN|PROC)\.[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)?$/;

/** Валидировать SPEC-конфиг: нотация ролей в `budget`/`context`, типы полей, `reviewLimit`. */
export function validateSpec(config: TFdSpecConfig): TFdSpecError[] {
  const errors: TFdSpecError[] = [];
  if (
    config.reviewLimit !== undefined &&
    (!Number.isInteger(config.reviewLimit) || config.reviewLimit < 0)
  ) {
    errors.push({
      path: 'reviewLimit',
      error: `must be a non-negative integer, got ${JSON.stringify(config.reviewLimit)}`,
    });
  }
  if (
    config.fixMode !== undefined &&
    config.fixMode !== 'bulk' &&
    config.fixMode !== 'item'
  ) {
    errors.push({
      path: 'fixMode',
      error: `must be 'bulk' or 'item', got ${JSON.stringify(config.fixMode)}`,
    });
  }
  if (config.fixReference !== undefined && typeof config.fixReference !== 'boolean') {
    errors.push({ path: 'fixReference', error: 'must be a boolean' });
  }
  for (const section of ['budget', 'context'] as const) {
    const map = config[section];
    if (map === undefined) continue;
    for (const [role, v] of Object.entries(map)) {
      if (!ROLE_RE.test(role)) {
        errors.push({
          path: `${section}.${role}`,
          error: `invalid role notation: "${role}" (expect KIND.FUNC[.INSTANCE])`,
        });
        continue;
      }
      if (section === 'budget') {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) {
          errors.push({ path: `budget.${role}`, error: 'must be an object (mapping), not null' });
          continue;
        }
        const maxTurns = (v as TFdBudgetSpec).maxTurns;
        if (maxTurns !== undefined && (typeof maxTurns !== 'number' || !Number.isInteger(maxTurns) || maxTurns < 1)) {
          errors.push({ path: `budget.${role}.maxTurns`, error: 'must be a positive integer' });
        }
      } else if (v !== undefined && (!Array.isArray(v) || v.some((t) => typeof t !== 'string'))) {
        errors.push({ path: `context.${role}`, error: 'must be an array of strings' });
      }
    }
  }
  return errors;
}

/**
 * Распарсить YAML в SPEC-конфиг. Неизвестные ключи и неверные типы скалярных
 * полей (`reviewLimit`/`fixMode`/`fixReference`) отклоняются здесь; диапазоны и
 * нотацию ролей в `budget`/`context` проверяет `validateSpec`.
 */
export function parseSpec(text: string): TFdSpecConfig {
  const raw = parse(text) as unknown;
  if (raw === null || raw === undefined) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('SPEC: корень должен быть объектом (mapping)');
  }
  const obj = raw as Record<string, unknown>;
  const KNOWN_KEYS = new Set(['budget', 'context', 'reviewLimit', 'fixMode', 'fixReference']);
  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`SPEC: неизвестный ключ "${key}"`);
  }
  const config: TFdSpecConfig = {};
  for (const section of ['budget', 'context'] as const) {
    const v = obj[section];
    if (v === undefined) continue;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new Error(`SPEC: ${section} должен быть объектом (mapping)`);
    }
    const map: Record<string, unknown> = {};
    for (const [role, val] of Object.entries(v as Record<string, unknown>)) {
      if (section === 'budget') {
        if (val === null || val === undefined || typeof val !== 'object' || Array.isArray(val)) {
          throw new Error(`SPEC: budget.${role} должен быть объектом (mapping)`);
        }
        const b = val as Record<string, unknown>;
        for (const k of Object.keys(b)) {
          if (k !== 'maxTurns') throw new Error(`SPEC: budget.${role}: неизвестный ключ "${k}"`);
        }
        if (b.maxTurns !== undefined && typeof b.maxTurns !== 'number') {
          throw new Error(`SPEC: budget.${role}.maxTurns должен быть числом`);
        }
        map[role] = b as TFdBudgetSpec;
      } else {
        if (val !== undefined && (!Array.isArray(val) || val.some((t) => typeof t !== 'string'))) {
          throw new Error(`SPEC: context.${role} должен быть массивом строк`);
        }
        map[role] = (val ?? []) as string[];
      }
    }
    if (section === 'budget') config.budget = map as Record<string, TFdBudgetSpec>;
    else config.context = map as Record<string, string[]>;
  }
  if (obj.reviewLimit !== undefined) {
    if (typeof obj.reviewLimit !== 'number') {
      throw new Error(`SPEC: reviewLimit должен быть числом, получено ${JSON.stringify(obj.reviewLimit)}`);
    }
    config.reviewLimit = obj.reviewLimit;
  }
  if (obj.fixMode !== undefined) {
    if (obj.fixMode !== 'bulk' && obj.fixMode !== 'item') {
      throw new Error(`SPEC: fixMode должен быть "bulk" или "item", получено ${JSON.stringify(obj.fixMode)}`);
    }
    config.fixMode = obj.fixMode;
  }
  if (obj.fixReference !== undefined) {
    if (typeof obj.fixReference !== 'boolean') {
      throw new Error(`SPEC: fixReference должен быть boolean, получено ${JSON.stringify(obj.fixReference)}`);
    }
    config.fixReference = obj.fixReference;
  }
  return config;
}

/** Прочитать и распарсить SPEC-файл (`fd.spec.yaml`). */
export async function readSpec(path: string): Promise<TFdSpecConfig> {
  return parseSpec(await readFile(path, 'utf8'));
}

/**
 * Резолв настройки роли с наследованием `INSTANCE`→`FUNC`: точный ключ `role`
 * побеждает; иначе — его `FUNC` (первые два сегмента). `AI.CODER.SENIOR` без
 * собственной записи наследует `AI.CODER`.
 */
export function resolveRoleSetting<T>(map: Record<string, T> | undefined, role: string): T | undefined {
  if (map === undefined) return undefined;
  if (Object.prototype.hasOwnProperty.call(map, role)) return map[role];
  const parts = role.split('.');
  if (parts.length > 2) return map[parts.slice(0, 2).join('.')];
  return undefined;
}
