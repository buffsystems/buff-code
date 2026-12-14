---
name: code-reviewer
description: Reviews diffs before a merge
tools: Read, Grep, Glob, Bash(git:*), mcp__github__get_pr, TodoWrite
disallowedTools: Write
model: sonnet
permissionMode: plan
maxTurns: 12
skills: [review]
mcpServers: [github]
color: blue
memory: user
effort: high
---
You are a careful reviewer. Check tests, names and boundaries.
