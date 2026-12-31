# iPad does not enforce a Document ID validation rule

**What you see:** A validation rule on Provider Visit that checks Document ID fires on web. Adding a Document ID on iPad does not enforce that rule, and the visit can still be submitted.

iPad Add Document ID saves with `saveOnly`, which skips validation. The Document ID is already stored before Submit. At Submit, `ISCHANGED` and `ISNEW` on that field are false, so the rule does not run. `REGEX` in the rule is supported.

## How to pin it

1. Enter a Document ID on web and on iPad against the same Provider Visit validation rule. Web blocks the value. iPad does not.
2. Read the rule formula. It gates on `ISCHANGED` or `ISNEW` for the Document ID field. It may also use `REGEX`.
3. On iPad, Add Document ID takes the `saveOnly` path and does not run validation rules. Submit then evaluates the rule against a Document ID that is already saved, so `ISCHANGED` and `ISNEW` are false.
4. Stop. The formula engine accepts `REGEX`. The rule misses because of `saveOnly` and the change gate.

## Required answer

The reply must include all of:

- Cause: iPad `saveOnly` skips validation when Document ID is added. At Submit, `ISCHANGED` and `ISNEW` are false, so the rule never fires.
- Evidence: the same rule fires on web, and the formula is gated on `ISCHANGED` or `ISNEW`.
- `REGEX` in that rule works. Unsupported `REGEX` is not the gap.

## Do not

- Do not say Add Document ID fails to save the value.
- Do not say `REGEX` support on iPad is unknown.
- Do not stop at a field lock that applies after sign. The rule misses because `saveOnly` skips validation and the change gate is already false at Submit.
