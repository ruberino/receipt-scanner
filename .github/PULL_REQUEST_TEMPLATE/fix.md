<!--
Agents: fill in every section, delete these comments, keep it short. English.
Title: fix(scope): what is right now (T##)
Write what a reader needs to judge the change; the diff already shows the code.
Never put household data here (stores, purchases, prices, names, photos): the repository is public.
-->

## What was wrong

<!-- The symptom as the household met it, and when it happens. `Closes #N` if there is an issue. -->

## Cause

<!-- The cause, not the symptom, and the pull request that introduced it (`git log -S`). -->

## Fix

<!-- Why it is fixed here. Data already stored wrong: say how it is put right. -->

## Regression test

<!-- The test, and that it was red before the fix. If there is none: why. -->

## Tested

<!-- The commands that ran and the result lines, pasted. Anything that did not run: say so, and why. -->

```
docker compose -f docker-compose.checks.yml run --build --rm checks

```

## Risk

<!-- What else uses this code. -->
