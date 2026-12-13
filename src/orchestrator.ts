import type { TFdContent } from 'flowdini-spec';
import { extractLinks, parseAddr, topicAddr, topicFields } from './addr.js';
import { roleCovers } from './role.js';
import { resolveRoleSetting } from './spec.js';
import type { TFdBudgetSpec, TFdSpecConfig } from './spec.js';
import { level1List, reviewFixIterations, isCrashed, isDone, isDraft } from './state.js';

/** Открытая дуга: топик с `fd-to`, на который ещё никто не ответил (`fd-reply`). */
export interface TFdOpenArc {
  /** Адрес топика-источника, например `REVIEW 1#BUG 1`. */
  addr: string;
  /** `fd-from` источника — кто ждёт ответа. */
  from: string[];
  /** `fd-to` — адресаты, кто должен ответить. */
  to: string[];
}

/** Следующий ход процесса: рекомендуемый раздел + открытая дуга (адресаты — в `arc.to`). */
export interface TFdNextStep {
  /** Рекомендуемый L1-раздел ответа; `null` — роль решает сама (например `AI.ANALYST`). */
  section: string | null;
  /** Открытая дуга, на которую отвечают. */
  arc: TFdOpenArc;
}

/** Индекс последнего рулевого ISSUE от HUMAN (`HUMAN.*` в `fd-from`) или -1, если нет.
 * Рулевой ISSUE перебивает всё, что было ДО него: и старые открытые дуги, и выданный ранее knowledge. */
function steeringCutoff(content: TFdContent): number {
  let steerAt = -1;
  content.itemList.forEach((item, i) => {
    if (isDraft(item.topic)) return; // черновик не рулит процессом
    const l1 = item.topic.level1;
    if (l1 === null || item.topic.level2 !== null) return;
    // DONE — терминальный рубеж: перебивает всё до него так же, как рулевой ISSUE.
    if (l1.title === 'DONE') { steerAt = i; return; }
    if (l1.title !== 'ISSUE') return;
    const from = topicFields(item.topic, 'fd-from');
    if (from.some((r) => roleCovers('HUMAN', r))) steerAt = i;
  });
  return steerAt;
}

export function openArcs(content: TFdContent): TFdOpenArc[] {
  // Рулевой ISSUE от HUMAN перебивает старые открытые дуги: всё ДО него не актуально.
  const steerAt = steeringCutoff(content);

  const arcs: TFdOpenArc[] = [];
  content.itemList.forEach((item, i) => {
    if (i < steerAt) return; // перебито рулевым ISSUE от HUMAN (или DONE)
    if (isDraft(item.topic)) return; // черновик не создаёт дугу
    const to = topicFields(item.topic, 'fd-to');
    if (to.length === 0) return;
    const addr = topicAddr(item.topic);
    if (addr === '') return;
    // Закрыта, только если ответил кто-то из адресатов (адресат покрывает ответившего)
    // репликой ПОСЛЕ источника (причинный порядок: ответ из прошлого не закрывает
    // новую дугу, ссылка на ещё не появившийся топик её не закрывает).
    const answered = to.some((t) =>
      content.itemList.slice(i + 1).some((later) => {
        if (isDraft(later.topic)) return false; // черновик не закрывает дугу
        const from = topicFields(later.topic, 'fd-from');
        if (!from.some((rf) => roleCovers(t, rf))) return false;
        return topicFields(later.topic, 'fd-reply').some((v) =>
          extractLinks(v).some((raw) => {
            const p = parseAddr(raw);
            return p !== null && p.filePath === '' && p.parts.join('#') === addr;
          }),
        );
      }),
    );
    if (answered) return;
    const from = topicFields(item.topic, 'fd-from');
    arcs.push({ addr, from, to });
  });
  return arcs;
}

/** Рекомендуемый L1-раздел ответа по типу источника и адресатам. */
function sectionFor(arc: TFdOpenArc): string | null {
  const l1 = arc.addr.split('#')[0].split(' ')[0];
  switch (l1) {
    case 'ISSUE':
      if (arc.to.some((r) => roleCovers('AI.CODER', r))) return 'CODE';
      if (arc.to.some((r) => roleCovers('AI.REVIEWER', r))) return 'REVIEW';
      return null; // AI.ANALYST: аналитик сам решает (QUESTIONS или передача ISSUE)
    case 'CODE':
    case 'FIX':
      return 'REVIEW';
    case 'REVIEW':
      return 'FIX';
    case 'QUESTIONS':
      return 'ANSWERS';
    default:
      return null;
  }
}

/**
 * Переоткрытие после DONE валидно: первый L1-раздел после DONE — ISSUE, чей
 * `fd-from` покрывается HUMAN. Иначе журнал битый (taskCheck ругает «section
 * after DONE» / «non-HUMAN reopen») — ход не даём, чтобы планировщик не
 * продолжал то, что валидатор отверг.
 */
function reopenAfterDoneIsValid(content: TFdContent): boolean {
  const l1s = level1List(content);
  const doneIdx = l1s.findIndex((l) => l.title === 'DONE');
  if (doneIdx === -1) return true; // DONE нет — обычный ход
  const reopen = l1s[doneIdx + 1];
  if (reopen === undefined) return true; // за DONE ничего нет (isDone уже бы сработал)
  if (reopen.title !== 'ISSUE') return false; // после DONE что-то кроме переоткрывающего ISSUE
  for (const item of content.itemList) {
    const l1 = item.topic.level1;
    if (l1 !== null && l1.title === reopen.title && l1.idx === reopen.idx && item.topic.level2 === null) {
      if (topicFields(item.topic, 'fd-from').some((r) => roleCovers('HUMAN', r))) return true;
    }
  }
  return false;
}

/**
 * Следующий ход: среди открытых дуг HUMAN-дуги приоритетнее (гибридный гейт —
 * пока человек не ответил, AI не приступает), иначе первая AI-дуга по порядку.
 * `null` — открытых ожиданий нет (таск завершён или затор).
 */
export function nextStep(content: TFdContent): TFdNextStep | null {
  if (isCrashed(content)) return null; // CRASH — терминальный маркер аварии, ход не даём
  if (isDone(content)) return null; // DONE — терминальный рубеж; переоткрытие — новый HUMAN ISSUE
  if (!reopenAfterDoneIsValid(content)) return null; // битый журнал после DONE — ход не даём
  const arcs = openArcs(content);
  if (arcs.length === 0) return null;
  const human = arcs.filter((a) => a.to.some((r) => roleCovers('HUMAN', r)));
  const chosen = (human.length > 0 ? human : arcs)[0];
  return { section: sectionFor(chosen), arc: chosen };
}

/**
 * Нужен ли гейт: `## Q` первым в следующем `REVIEW`. Срабатывает, когда число
 * уже состоявшихся REVIEW-итераций достигло `spec.reviewLimit` (следующий REVIEW
 * превысит порог). Без `reviewLimit` гейт выключен.
 */
export function gateDue(content: TFdContent, spec: TFdSpecConfig): boolean {
  if (spec.reviewLimit === undefined) return false;
  return reviewFixIterations(content) >= spec.reviewLimit;
}

/** Поручение роли: оси исполнения + контекст + knowledge + открытые дуги к этой роли. */
export interface TFdRoleBrief {
  /** Роль (как запрошена). */
  role: string;
  /** Бюджет роли (`budget.<роль>` из SPEC) с наследованием `INSTANCE`→`FUNC`. */
  budget?: TFdBudgetSpec;
  /** SPEC-биндинги (`context`) — обязательный минимум контекста. */
  context: string[];
  /** Файлы knowledge из `ISSUE`, адресованных роли (`fd-knowledge`). */
  knowledge: string[];
  /** Открытые дуги, адресованные этой роли (адресат покрывает роль). */
  arcs: TFdOpenArc[];
}

/** Собрать поручение роли: оси, SPEC-биндинги, `fd-knowledge`, её открытые дуги. */
export function roleBrief(spec: TFdSpecConfig, role: string, content: TFdContent): TFdRoleBrief {
  const budget = resolveRoleSetting(spec.budget, role);
  const context = resolveRoleSetting(spec.context, role) ?? [];
  const arcs = openArcs(content).filter((a) => a.to.some((r) => roleCovers(r, role)));
  // knowledge из ISSUE до рулевого ISSUE перебит так же, как и дуги: не виден последующим ролям.
  const steerAt = steeringCutoff(content);
  const knowledge: string[] = [];
  content.itemList.forEach((item, i) => {
    if (i < steerAt) return;
    const l1 = item.topic.level1;
    if (l1 === null || l1.title !== 'ISSUE' || item.topic.level2 !== null) return;
    const to = topicFields(item.topic, 'fd-to');
    if (!to.some((r) => roleCovers(r, role))) return;
    knowledge.push(...topicFields(item.topic, 'fd-knowledge'));
  });
  return { role, budget, context, knowledge, arcs };
}
