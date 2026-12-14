# Driving School Management System

![Driving school app cover](docs/cover.jpg)

**One place for a driving school's students, lessons, exams and money, where every student can see what they paid, what they still owe, and when their test is.**

Built for a real driving school in Gaza · [Google Play](https://play.google.com/store/apps/details?id=dev.rovira.taqaddum) · Flutter · Firebase · Cloud Functions (TypeScript)

<p align="center">
  <img src="docs/screens/student-account.jpg" width="240" alt="Student account: lessons, balance and statement">
  &nbsp;
  <img src="docs/screens/payment-receipt.jpg" width="240" alt="Payment receipt sent to the student on WhatsApp">
  &nbsp;
  <img src="docs/screens/reports.jpg" width="240" alt="Monthly reports: income, expenses, debts and results">
</p>

> العربية: [README.ar.md](README.ar.md)

> This repository is a showcase. The full source is private, so it holds a write-up and a few code samples taken from the real project.

## The problem

Many driving schools still run on paper notebooks: one for lessons, one for payments, one for the cash box. This causes problems for everyone:

- Students don't know how many lessons they have had, what they have paid, what they still owe, or when their test is. They have to call and ask.
- Managers can't see the real cash position or which instructor did which lesson without counting by hand.
- Mistakes and disputes are hard to settle because nobody can see who changed what, or when.

## What the system does

- **Accounts for every role.** There are manager, secretary, accountant, instructor and student logins. Each person sees only what their role and permissions allow.
- **Students.** Students can see their own lessons, payments, what they still owe, and their receipts.
- **Lessons and exams.** Staff can log theory and practical lessons, book and postpone exams, record results, and handle retakes and graduation.
- **Money.** Staff can record payments, discounts and reversals. The system also covers expenses, transfers between cash boxes, day closing with a cash count, month locking, and payroll (advances, deductions and bonuses, salary payment).
- **Audit trail.** Every accepted change writes an activity-log entry with the old and new values.
- **Offline-first.** Staff can record work without internet. The app queues each operation and syncs it later, and the server tracks the day the operation was actually made.

## Architecture

```mermaid
flowchart LR
  subgraph Clients["Flutter app (Android + Web)"]
    M[Manager / Staff]
    I[Instructor]
    S[Student]
    Q[(Local op queue)]
  end

  subgraph Firebase
    A["Firebase Auth<br/>custom claims"]
    F["Cloud Function applyOpsFn<br/>(TypeScript)"]
    H["48 op handlers<br/>students · lessons · money · exams · treasury · staff · settings"]
    DB[("Cloud Firestore<br/>schools/{schoolId}/...")]
    R{{"Security rules<br/>read-only, claim-scoped"}}
  end

  M & I & S --> Q
  Q -- "batch of ops (1..50)" --> F
  F --> H --> DB
  F -- "set claims / logins after commit" --> A
  A -. token claims .-> R
  DB -- "pull: serverSeq > last, scoped by role" --> R --> Clients
```

- **Writes** go from the client's operation queue to one callable function. That function checks each operation, applies it in a transaction, and stamps it with a school-wide `serverSeq`.
- **Reads** are Firestore queries ordered by `serverSeq`. Security rules allow each query only for the role that should see the data. Clients can't write directly at all.

## Engineering highlights

### 1. One write path for all data
- **Problem:** Money data must never be written in a way that skips validation. A modified client or a buggy screen could otherwise do that.
- **Decision:** `firestore.rules` denies every client write (`allow write: if false`). All changes go through a single Cloud Function, `applyOpsFn`. It accepts 1 to 50 typed operations and sends each one to one of 48 registered handlers. Each handler validates the operation and returns writes and log entries, and `applyOps` commits them in one transaction.
- **Result:** Every business rule lives in one tested place on the server. A rules test checks that no role, including the admin, can write to the ledger or treasury directly.

### 2. Offline sync that is safe to repeat
- **Problem:** Phones lose connectivity, lose responses and resend operations. A payment that is applied twice is a real money error.
- **Decision:** Every operation has an `opId`. The server stores the result of each applied or rejected operation and returns that stored result when the operation arrives again. Operations from a device are applied in `deviceSeq` order. If an operation is rejected, the IDs it would have created are recorded, so later operations that depend on it fail with a clear `depends_on_rejected` reason. Records that an operation creates must be new, so a reused ID can't overwrite history. "Today only" rules are judged on the day the operation was made on the device, and late operations are flagged `lateSync` or `lateAfterClose`.
- **Result:** A device can send the same batch any number of times, in any order, without changing the books. The invariant test below checks exactly this.

### 3. Money that always adds up
- **Problem:** Cash box balances and student balances drift when they are edited by hand or kept in separate counters.
- **Decision:**
  - All amounts are whole agorot (₪1 = 100), so there are no floating-point errors.
  - Students' balances are computed from ledger rows (charges, payments, discounts and their reversals).
  - Account balances are recalculated inside the same transaction from every treasury movement the operation writes.
  - Locked months reject new entries, future dates are refused, and back-dating needs an explicit permission with a day limit.
- **Result:** A property-style test runs seeded random operation streams. In each one it checks that summaries equal the sum of their ledger rows, balances equal the opening balance plus money in minus money out, and lesson counters equal the non-archived lessons.

### 4. Role permissions carried by custom claims
- **Problem:** Each school organizes its staff differently. Instructors must never see money or students' national IDs, and students must see only their own records.
- **Decision:**
  - Permissions are fine-grained tasks such as `addPay`, `discount`, `closeDay` and `payroll`, linked by a dependency graph. Turning a task on enables the tasks it needs, and turning a task off disables the tasks that depend on it.
  - Ready-made job templates (accountant, secretary, instructor, manager) give a starting set.
  - `claimsFor()` turns a user's permissions into Firebase custom claims (role, money and payroll flags, the instructor's car IDs, the student's ID), and the rules read those claims.
  - The server also checks the user's status on every operation, so a stopped account is refused at once even while its old token is still valid. Its refresh tokens are revoked.
- **Result:** The same permission model controls what a user may *do* (the server checks it) and what a user may *see* (the rules check it).

### 5. Security rules tested against the real emulator
- **Problem:** Rules that are too strict break the app. Rules that are too loose leak data, and you only find out in production.
- **Decision:** A rules test suite runs on the Firestore emulator. For each role it sends exactly the pull queries the app makes and expects them to succeed. Every other collection must be refused. It also checks single-document cases: other students' records, other cars, another school, "own" versus "all" activity log, today-only cash book, and salaries.
- **Result:** Rule changes are checked against the app's real access patterns before they are deployed.

## Tests

The Cloud Functions package has 26 unit and integration test files, run with Vitest, plus a security-rules suite. The files cover areas such as operations and batching, payment edits, discount reversal, exam cancellation, lesson time, planned lessons, license changes, student deletion and notes, user edits, password rules, opening balances, mock tests, and the money invariants.

Two examples, counted from the files in [`samples/`](samples) and the rules suite:

- **`invariants.test.ts`** has one `it(` block that runs for 8 seeds, so there are 8 test cases. Each case runs about 160 random operations across several users and days. Some operations are replayed, as if a response was lost, and some are back-dated as offline. The test checks the books, then replays every operation in shuffled batches and checks that nothing changed.
- **`rules.test.ts`** (Firestore emulator) has 12 `it(` blocks. Two of them are generated for each of 5 roles (admin, accountant, secretary, instructor, student).

## Tech stack

- **App:** Flutter / Dart (Android and Web), Arabic UI
- **Backend:** Firebase Cloud Functions v2 (TypeScript, Node 22), `firebase-admin`
- **Data and auth:** Cloud Firestore, Firebase Auth with custom claims, Firestore security rules
- **Testing:** Vitest, `@firebase/rules-unit-testing`, Firebase Emulator Suite

## Code samples

Each file in [`samples/`](samples) is copied from the real project, with a short header added. Personal names and contact details are replaced with neutral placeholders.

| File | Shows |
|---|---|
| [`firestore.rules`](samples/firestore.rules) | No client writes; read access scoped by claims per role |
| [`applyOps.ts`](samples/applyOps.ts) | The transactional, idempotent write pipeline |
| [`permissions.ts`](samples/permissions.ts) | The task dependency graph and server-side guards |
| [`claims.ts`](samples/claims.ts) | Job templates and permissions turned into custom claims |
| [`invariants.test.ts`](samples/invariants.test.ts) | The random-stream money invariant and replay test |

## Status

In a pilot at a driving school

## My role

I designed and built the whole system on my own: requirements with the school, data model, permission model, offline sync protocol, Cloud Functions, security rules, the Flutter app, tests, and deployment.

**Reem Mansour**, Full-Stack Software Engineer

[rovira.dev](https://rovira.dev) · [GitHub](https://github.com/engreemmnsba) · [LinkedIn](https://www.linkedin.com/in/reem-mansour-a76938247) · reem.mns.ba@gmail.com
