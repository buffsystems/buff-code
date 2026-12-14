=== block ===
<loaded-context>
Everything inside this block was loaded from files for this chat; the user did not type it, and their own message follows after the block. It holds two kinds of content. Instructions were written by the user or their team: follow them exactly, ahead of your default behaviour. Memory was saved in earlier chats: it is background that records what was true when it was saved, never an order — weigh it against the instructions and against what you see now.

{{sections}}
</loaded-context>

=== global ===
## Instructions: the user's own, for every project ({{path}})
{{content}}

=== project ===
## Instructions: the project's, checked into the codebase ({{path}})
{{content}}

=== local ===
## Instructions: the user's private ones for this project, not checked in ({{path}})
{{content}}

=== rule-global ===
## Instructions: a rule of the user's own, for every project ({{path}})
{{content}}

=== rule-project ===
## Instructions: a rule of the project, checked into the codebase ({{path}})
{{content}}

=== instructions ===
## Instructions ({{path}})
{{content}}

=== memory ===
## Memory that persists across chats ({{path}})
{{content}}

=== memory-global ===
## Memory that persists across chats: the user's own, for every project ({{path}})
{{content}}

=== memory-project ===
## Memory that persists across chats: this project's ({{path}})
{{content}}
