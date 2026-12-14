---
description: Review a pull request
argument-hint: [pr-number]
allowed-tools: Bash(gh:*)
---
Review pull request #$1 and summarise the risks.

Context: !`gh pr view $1`
