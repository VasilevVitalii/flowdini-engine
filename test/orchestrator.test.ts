import { textToStructure } from 'flowdini-spec';
import type { TFdContent } from 'flowdini-spec';
import { describe, expect, it } from 'vitest';
import { gateDue, nextStep, openArcs, roleBrief } from '../src/orchestrator.js';
import { isCrashed } from '../src/state.js';
import { parseSpec } from '../src/spec.js';

function contentOf(md: string): TFdContent {
  return textToStructure(md, true);
}

describe('openArcs', () => {
  it('fd-to без fd-reply — открыта; с fd-reply — закрыта', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

body

# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.ANALYST]

body

# ANSWERS 1

## A 1
[fd-from:: HUMAN.ANALYST]
[fd-to:: AI.ANALYST]
[fd-reply:: [[#QUESTIONS 1#Q 1]]]

body
`);
    expect(openArcs(c)).toEqual([
      { addr: 'ISSUE 1', from: ['AI.WRITER'], to: ['AI.ANALYST'] },
      { addr: 'ANSWERS 1#A 1', from: ['HUMAN.ANALYST'], to: ['AI.ANALYST'] },
    ]);
  });

  it('fd-to в теле (source body) не управляет дугами', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.ANALYST]

Поле в теле, а не в свойствах:
[fd-to:: AI.CODER]
`);
    expect(openArcs(c)).toEqual([
      { addr: 'ISSUE 1', from: ['AI.WRITER'], to: ['AI.ANALYST'] },
      { addr: 'QUESTIONS 1#Q 1', from: ['AI.ANALYST'], to: ['HUMAN.ANALYST'] },
    ]);
  });

  it('подтопики FIX → AI.REVIEWER открыты', () => {
    const c = contentOf(`# FIX 1

## BUG 1
[fd-from:: AI.CODER.SENIOR]
[fd-to:: AI.REVIEWER]

fixed
`);
    expect(openArcs(c)).toEqual([{ addr: 'FIX 1#BUG 1', from: ['AI.CODER.SENIOR'], to: ['AI.REVIEWER'] }]);
  });

  it('fd-reply от не-адресата не закрывает дугу', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

body

# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.CODER]

body

# ANSWERS 1

## A 1
[fd-from:: HUMAN.ANALYST]
[fd-to:: AI.ANALYST]
[fd-reply:: [[#QUESTIONS 1#Q 1]]]

body
`);
    // Q 1 адресована HUMAN.CODER, а ответил HUMAN.ANALYST → дуга остаётся открытой.
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ISSUE 1', 'QUESTIONS 1#Q 1', 'ANSWERS 1#A 1']);
  });

  it('рулевой ISSUE от HUMAN перебивает старые открытые дуги', () => {
    const c = contentOf(`# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body

# ISSUE 2
[fd-from:: HUMAN.CODER]
[fd-to:: AI.ANALYST]

сменить курс
`);
    // CODE 1 → AI.REVIEWER перебит; осталась только дуга рулевого ISSUE.
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ISSUE 2']);
  });

  it('дуги ПОСЛЕ рулевого ISSUE остаются в игре', () => {
    const c = contentOf(`# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body

# ISSUE 2
[fd-from:: HUMAN.CODER]
[fd-to:: AI.ANALYST]

сменить курс

# CODE 2
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body2
`);
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ISSUE 2', 'CODE 2']);
  });

  it('ISSUE от AI.WRITER (не HUMAN) дуги НЕ перебивает', () => {
    const c = contentOf(`# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body

# ISSUE 2
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

постановка
`);
    expect(openArcs(c).map((a) => a.addr)).toEqual(['CODE 1', 'ISSUE 2']);
  });

  it('последний рулевой ISSUE отменяет всё до него, включая предыдущий рулевой', () => {
    const c = contentOf(`# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body

# ISSUE 2
[fd-from:: HUMAN.CODER]
[fd-to:: AI.ANALYST]

курс 1

# CODE 3
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body3

# ISSUE 4
[fd-from:: HUMAN.CODER]
[fd-to:: AI.ANALYST]

курс 2
`);
    // Всё до ISSUE 4 (включая ISSUE 2 и CODE 3) перебито; осталась только ISSUE 4.
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ISSUE 4']);
  });

  it('reply из прошлого (до топика) не закрывает дугу', () => {
    const c = contentOf(`# ANSWERS 1

## A 1
[fd-from:: HUMAN.ANALYST]
[fd-to:: AI.ANALYST]
[fd-reply:: [[#QUESTIONS 1#Q 1]]]

body

# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.ANALYST]

body
`);
    // A 1 ссылается на Q 1, но стоит ДО него — причинный порядок не даёт закрыть Q 1.
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ANSWERS 1#A 1', 'QUESTIONS 1#Q 1']);
  });

  it('DONE перебивает старые открытые дуги (рубеж)', () => {
    const c = contentOf(`# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

body

# DONE 1
[fd-from:: HUMAN.ANALYST]

closed

# ISSUE 2
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

reopen
`);
    // CODE 1 до DONE — перебит; ISSUE 2 после DONE — остаётся.
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ISSUE 2']);
  });

  it('draft-скелет ответа (fd-state:: draft) не закрывает дугу вопроса', () => {
    const c = contentOf(`# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.ANALYST]

вопрос

# ANSWERS 1

## A 1
[fd-from:: HUMAN.ANALYST]
[fd-reply:: [[#QUESTIONS 1#Q 1]]]
[fd-state:: draft]
`);
    // Черновик не закрывает Q 1 (и сам, без fd-to, не открывает дугу).
    expect(openArcs(c)).toEqual([
      { addr: 'QUESTIONS 1#Q 1', from: ['AI.ANALYST'], to: ['HUMAN.ANALYST'] },
    ]);
  });

  it('снятие draft (тело + fd-to) — ответ закрывает дугу и открывает свою', () => {
    const c = contentOf(`# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.ANALYST]

вопрос

# ANSWERS 1

## A 1
[fd-from:: HUMAN.ANALYST]
[fd-to:: AI.ANALYST]
[fd-reply:: [[#QUESTIONS 1#Q 1]]]

ответ
`);
    expect(openArcs(c).map((a) => a.addr)).toEqual(['ANSWERS 1#A 1']);
  });
});

describe('nextStep', () => {
  it('CRASH с fd-to (эскалация кодер→аналитик) → дуга аналитику, section null', () => {
    const c = contentOf(`# CRASH 1\n[fd-from:: AI.CODER]\n[fd-to:: AI.ANALYST]\n\nкодер упал\n`);
    const step = nextStep(c);
    expect(step?.arc.to).toEqual(['AI.ANALYST']);
    expect(step?.section).toBeNull();
  });

  it('HUMAN-дуга приоритетнее AI-дуги', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

# QUESTIONS 1

## Q 1
[fd-from:: AI.ANALYST]
[fd-to:: HUMAN.ANALYST]

body
`);
    const step = nextStep(c);
    expect(step?.arc.to).toEqual(['HUMAN.ANALYST']);
    expect(step?.section).toBe('ANSWERS');
  });

  it('ISSUE к AI.CODER → CODE', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]

body
`);
    const step = nextStep(c);
    expect(step?.arc.to).toEqual(['AI.CODER']);
    expect(step?.section).toBe('CODE');
  });

  it('FIX → REVIEW', () => {
    const c = contentOf(`# FIX 1
[fd-from:: AI.CODER.SENIOR]
[fd-to:: AI.REVIEWER]

body
`);
    expect(nextStep(c)?.section).toBe('REVIEW');
  });

  it('DONE последним — null (не зацикливаем)', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

# DONE 1
[fd-from:: HUMAN.ANALYST]

closed
`);
    expect(nextStep(c)).toBeNull();
  });

  it('DONE с открытой AI-дугой ДО него — всё равно null', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]

body

# DONE 1
[fd-from:: HUMAN.ANALYST]

closed
`);
    expect(nextStep(c)).toBeNull();
  });

  it('DONE + переоткрытие от не-HUMAN — ход не даём (битый журнал)', () => {
    const c = contentOf(`# DONE 1
[fd-from:: HUMAN.ANALYST]

closed

# ISSUE 2
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

reopen
`);
    expect(nextStep(c)).toBeNull();
  });

  it('DONE + переоткрытие от HUMAN — ход есть', () => {
    const c = contentOf(`# DONE 1
[fd-from:: HUMAN.ANALYST]

closed

# ISSUE 2
[fd-from:: HUMAN.CODER]
[fd-to:: AI.ANALYST]

reopen
`);
    expect(nextStep(c)).not.toBeNull();
  });

  it('ISSUE к AI.ANALYST → section null (аналитик решает)', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

body
`);
    expect(nextStep(c)?.section).toBeNull();
  });

  it('пустой журнал → null', () => {
    expect(nextStep(contentOf(''))).toBeNull();
  });

  it('завершён DONE (без fd-to) → null', () => {
    const c = contentOf(`# DONE 1
[fd-from:: HUMAN.CODER]

закрыто
`);
    expect(nextStep(c)).toBeNull();
  });

  it('CRASH при открытых дугах → null (авария, ход не даём)', () => {
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.WRITER]
[fd-to:: AI.ANALYST]

body

# CRASH 1

непредвиденная ошибка

~~~
broken link: "[[#ISSUE 9]]"
~~~
`);
    expect(nextStep(c)).toBeNull();
  });
});

describe('isCrashed', () => {
  it('есть # CRASH n → true', () => {
    expect(isCrashed(contentOf(`# CRASH 1\n\nошибка\n`))).toBe(true);
  });

  it('без CRASH → false', () => {
    expect(isCrashed(contentOf(`# ISSUE 1\n[fd-from:: AI.WRITER]\n[fd-to:: AI.ANALYST]\n\nbody\n`))).toBe(false);
  });

  it('# CRASH n с fd-to (обрабатываемая эскалация) → НЕ терминал', () => {
    expect(
      isCrashed(contentOf(`# CRASH 1\n[fd-from:: AI.CODER]\n[fd-to:: AI.ANALYST]\n\nкодер упал\n`)),
    ).toBe(false);
  });
});

describe('gateDue', () => {
  const twoReviews = `# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]

# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]

# REVIEW 1

## BUG 1
[fd-from:: AI.REVIEWER]
[fd-to:: AI.CODER]
[fd-reply:: [[#CODE 1]]]

# FIX 1

## BUG 1
[fd-from:: AI.CODER.SENIOR]
[fd-to:: AI.REVIEWER]
[fd-reply:: [[#REVIEW 1#BUG 1]]]

# REVIEW 2

## BUG 1
[fd-from:: AI.REVIEWER]
[fd-to:: AI.CODER]
[fd-reply:: [[#FIX 1#BUG 1]]]

# FIX 2

## BUG 1
[fd-from:: AI.CODER.SENIOR]
[fd-to:: AI.REVIEWER]
[fd-reply:: [[#REVIEW 2#BUG 1]]]
`;

  it('число REVIEW достигло порога → true', () => {
    expect(gateDue(contentOf(twoReviews), parseSpec('spec:\n  review-limit: 2\n'))).toBe(true);
  });

  it('ниже порога → false', () => {
    const one = twoReviews.slice(0, twoReviews.indexOf('# REVIEW 2'));
    expect(gateDue(contentOf(one), parseSpec('spec:\n  review-limit: 2\n'))).toBe(false);
  });

  it('без reviewLimit → false', () => {
    expect(gateDue(contentOf(twoReviews), parseSpec(''))).toBe(false);
  });

  it('review-limit: 0 — гейт с первого REVIEW (порог 0 достигнут всегда)', () => {
    expect(gateDue(contentOf(twoReviews), parseSpec('spec:\n  review-limit: 0\n'))).toBe(true);
    expect(gateDue(contentOf(''), parseSpec('spec:\n  review-limit: 0\n'))).toBe(true);
  });
});

describe('roleBrief', () => {
  it('оси, контекст, knowledge, дуги роли', () => {
    const spec = parseSpec(`spec:
  review-limit: 1
  budget:
    AI.CODER:
      max-turns: 20
  context:
    AI.CODER: [knowledge/gi/schema.md]
`);
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]
[fd-knowledge:: gi/schema.md]

body

# ISSUE 2
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]

body
`);
    const brief = roleBrief(spec, 'AI.CODER.JUNIOR', c);
    expect(brief.budget?.maxTurns).toBe(20);
    expect(brief.context).toEqual(['knowledge/gi/schema.md']);
    expect(brief.knowledge).toEqual(['gi/schema.md']);
    expect(brief.arcs.map((a) => a.addr)).toEqual(['ISSUE 1', 'ISSUE 2']);
  });

  it('рулевой ISSUE от HUMAN перебивает knowledge из старых ISSUE', () => {
    const spec = parseSpec('');
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]
[fd-knowledge:: a.md]

body

# ISSUE 2
[fd-from:: HUMAN.CODER]
[fd-to:: AI.ANALYST]

сменить курс

# ISSUE 3
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]
[fd-knowledge:: b.md]

body
`);
    // a.md из ISSUE 1 — до рулевого ISSUE 2 → перебит; b.md из ISSUE 3 — остаётся.
    expect(roleBrief(spec, 'AI.CODER.JUNIOR', c).knowledge).toEqual(['b.md']);
  });

  it('без рулевого ISSUE knowledge накапливается по ISSUE к роли', () => {
    const spec = parseSpec('');
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]
[fd-knowledge:: a.md]

body

# ISSUE 2
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]
[fd-knowledge:: b.md]

body
`);
    expect(roleBrief(spec, 'AI.CODER.JUNIOR', c).knowledge).toEqual(['a.md', 'b.md']);
  });

  it('knowledge остаётся у кодера на FIX (дуга ISSUE→CODER уже закрыта)', () => {
    const spec = parseSpec('');
    const c = contentOf(`# ISSUE 1
[fd-from:: AI.ANALYST]
[fd-to:: AI.CODER]
[fd-knowledge:: a.md]

body

# CODE 1
[fd-from:: AI.CODER.JUNIOR]
[fd-to:: AI.REVIEWER]
[fd-reply:: [[#ISSUE 1]]]

code

# REVIEW 1
[fd-from:: AI.REVIEWER]
[fd-to:: AI.CODER.SENIOR]
[fd-reply:: [[#CODE 1]]]

review
`);
    // ISSUE 1 → CODER закрыт ответом CODE 1, но knowledge не должен пропадать на FIX.
    expect(roleBrief(spec, 'AI.CODER.SENIOR', c).knowledge).toEqual(['a.md']);
  });
});
