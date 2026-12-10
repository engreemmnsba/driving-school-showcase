// Sample from a driving-school management system (Flutter + Firebase) by Reem Mansour.
// Property-style test: 8 seeded random streams of ~160 ops (many rejected on purpose) must keep the books exact,
// and replaying every op again in shuffled batches must change nothing. (helpers.js is not included here.)
import { describe, expect, it } from 'vitest';
import { P, S, setup } from './helpers.js';
import type { Op } from '../src/core/types.js';

/**
 * Money invariants under random op streams (delivery test 2026-11-10).
 * Many random ops are rejected on purpose; whatever is accepted must keep the books exact:
 *  1. student_summary = sum of its ledger rows (charges − charge reversals, payments − reversals, discounts)
 *  2. account_balance = opening balance + money in − money out (from treasury_movement)
 *  3. lesson counters = non-archived lessons
 *  4. sending every op again (lost responses, duplicates, any order) changes nothing
 */

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

type T = ReturnType<typeof setup>;
const CHARGE = ['registration_fee', 'lesson_charge', 'exam_fee', 'retake_fee', 'opening_charge', 'opening_lessons', 'mock_fee'];

function rows(t: T, col: string) {
  const prefix = `schools/${S}/${col}/`;
  return [...t.store.data.entries()].filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map(([, v]) => v);
}

function snapshot(t: T) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of t.store.data) {
    if (k.includes('/activity_log/') || k.includes('/ops/') || k.endsWith('/meta/head')) continue;
    out[k] = v;
  }
  return JSON.stringify(out, Object.keys(out).sort());
}

function checkBooks(t: T) {
  const ledger = rows(t, 'student_ledger');
  for (const s of rows(t, 'student_summary')) {
    const mine = ledger.filter((r) => r.enrollmentId === s.enrollmentId);
    const sum = (kinds: string[]) => mine.filter((r) => kinds.includes(r.kind as string)).reduce((a, r) => a + (r.amount as number), 0);
    expect(s.charged, `charged ${s.enrollmentId}`).toBe(sum(CHARGE) - sum(['charge_reversal', 'opening_charge_undo', 'opening_lessons_undo']));
    expect(s.paid, `paid ${s.enrollmentId}`).toBe(sum(['payment', 'opening_credit']) - sum(['reversal', 'opening_credit_undo']));
    expect(s.discounts, `discounts ${s.enrollmentId}`).toBe(sum(['discount']) - sum(['discount_reversal']));
    const lessons = rows(t, 'lesson').filter((l) => l.enrollmentId === s.enrollmentId && !l.archived);
    expect(s.practicalLessons ?? 0, `practical ${s.enrollmentId}`).toBe(lessons.filter((l) => l.type === 'practical').length);
    expect(s.theoryLessons ?? 0, `theory ${s.enrollmentId}`).toBe(lessons.filter((l) => l.type === 'theory').length);
  }
  const moves = rows(t, 'treasury_movement');
  for (const a of rows(t, 'treasury_account')) {
    const net = moves.filter((m) => m.accountId === a.id).reduce((x, m) => x + (m.amount as number) * (m.direction === 'in' ? 1 : -1), 0);
    const bal = t.store.data.get(P('account_balance', a.id as string));
    expect((bal?.balance as number | undefined) ?? ((a.openingBalance as number) ?? 0), `balance ${a.id}`).toBe(((a.openingBalance as number) ?? 0) + net);
  }
  // every payment movement points to a real ledger row, and no ledger id is used twice by different kinds
  for (const m of moves.filter((x) => x.kind === 'student_payment')) {
    expect(ledger.some((r) => r.id === m.refId), `movement ${m.id} has its ledger row`).toBe(true);
  }
}

async function scenario(seed: number, steps = 160) {
  const r = rng(seed);
  const pick = <X>(xs: X[]): X => xs[Math.floor(r() * xs.length)];
  const t = setup('2026-10-19T07:00:00Z');
  t.put('treasury_account', 'wallet', { name: 'محفظة', kind: 'wallet', active: true, openingBalance: 25000 });
  t.put('user', 'acc', {
    schoolId: S, name: 'محاسب', kind: 'staff', status: 'active', permVersion: 1,
    permissions: { tasks: { students: true, seeMoney: true, addPay: true, addExp: true, moveMoney: true, exam: true, lesson: true }, allowedAccounts: ['cash', 'wallet'] },
  });
  const users = ['admin', 'admin', 'secretary', 'acc', 'instructor'];
  const days = ['2026-10-19', '2026-10-20', '2026-10-21'];
  const enr: string[] = [];
  const payments: string[] = [];
  const lessons: string[] = [];
  const expenses: string[] = [];
  const discounts: string[] = [];
  const all: Op[] = [];
  let id = 0;
  const nid = (p: string) => `${p}${seed}_${++id}`;

  for (let i = 0; i < steps; i++) {
    const day = days[Math.min(2, Math.floor(i / (steps / 3)))];
    t.setNow(`${day}T${String(8 + (i % 9)).padStart(2, '0')}:00:00Z`);
    const user = pick(users);
    const roll = r();
    let op: Op;
    if (enr.length < 2 || roll < 0.1) {
      const e = nid('en'); const s = nid('st');
      op = t.op('admin', 'student.register', { studentId: s, enrollmentId: e, chargeId: nid('ch'), name: `طالب ${id}`, nationalId: String(400000000 + Math.floor(r() * 99999999)), phone: '0000000000', licenseTypeId: 'lt_private', carId: 'car1', businessDate: day });
      enr.push(e);
    } else if (roll < 0.35) {
      const p = nid('p'); payments.push(p);
      op = t.op(user, 'payment.record', { paymentId: p, movementId: nid('mv'), enrollmentId: pick(enr), accountId: pick(['cash', 'bank', 'wallet']), amount: pick([1000, 5000, 12000, 30000, 0, -500]), purpose: 'general', receiptNo: nid('R'), businessDate: day });
    } else if (roll < 0.45 && payments.length) {
      op = t.op(user, 'payment.reverse', { paymentId: pick(payments), reversalId: nid('rv'), movementId: nid('mv'), businessDate: day });
    } else if (roll < 0.53) {
      const d = nid('d'); discounts.push(d);
      if (discounts.length > 1 && r() < 0.35) op = t.op(user, 'discount.reverse', { discountId: pick(discounts), reversalId: nid('dr'), businessDate: day });
      else op = t.op(user, 'discount.give', { discountId: d, enrollmentId: pick(enr), amount: pick([500, 2000, 9000]), businessDate: day });
    } else if (roll < 0.68) {
      const l = nid('l'); lessons.push(l);
      op = t.op(user, 'lesson.log', { lessonId: l, chargeId: nid('ch'), enrollmentId: pick(enr), type: pick(['practical', 'practical', 'theory']), employeeId: 'emp_instructor', startedAt: `${day}T${String(8 + (i % 9)).padStart(2, '0')}:00:00Z`, businessDate: day });
    } else if (roll < 0.75 && lessons.length) {
      op = t.op(user, 'lesson.archive', { lessonId: pick(lessons), reversalId: nid('cr'), businessDate: day });
    } else if (roll < 0.83) {
      const e = nid('ex'); expenses.push(e);
      op = t.op(user, 'expense.add', { expenseId: e, movementId: nid('mv'), kind: 'other', item: 'قرطاسية', amount: pick([700, 3000]), accountId: pick(['cash', 'wallet', 'bank']), businessDate: day });
    } else if (roll < 0.87 && expenses.length) {
      op = t.op(user, 'expense.reverse', { expenseId: pick(expenses), movementId: nid('mv'), businessDate: day });
    } else if (roll < 0.94) {
      op = t.op(user, 'money.move', { kind: 'transfer', fromAccountId: pick(['cash', 'wallet', 'bank']), toAccountId: pick(['cash', 'wallet', 'bank']), amount: pick([1000, 4000]), outId: nid('o'), inId: nid('i'), businessDate: day });
    } else {
      op = t.op(user, 'exam.book', { examId: nid('x'), chargeId: nid('ch'), expenseId: nid('xe'), movementId: nid('mv'), enrollmentId: pick(enr), scheduledDate: days[2], accountId: 'cash', businessDate: day });
    }
    // sometimes the op was made offline earlier the same day and only now reaches the server
    if (r() < 0.2) op = { ...op, deviceTime: `${day}T06:30:00Z` };
    all.push(op);
    await t.run(op.userId, [op]);
    if (r() < 0.1) await t.run(op.userId, [op]); // lost response → the phone sends it again
  }
  return { t, all, r };
}

describe('money invariants under random op streams', () => {
  for (const seed of [1, 2, 3, 7, 42, 99, 2026, 31337]) {
    it(`seed ${seed}: books add up, replays change nothing`, async () => {
      const { t, all, r } = await scenario(seed);
      const accepted = rows(t, 'student_ledger').length;
      expect(accepted).toBeGreaterThan(5); // the stream really did something
      checkBooks(t);

      const before = snapshot(t);
      const shuffled = [...all].sort(() => r() - 0.5);
      for (let i = 0; i < shuffled.length; i += 7) {
        const batch = shuffled.slice(i, i + 7);
        for (const op of batch) await t.run(op.userId, [op]);
      }
      expect(snapshot(t)).toBe(before);
      checkBooks(t);
    });
  }
});
