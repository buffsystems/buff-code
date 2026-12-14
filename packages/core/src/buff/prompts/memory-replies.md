=== saved ===
Saved to {{scope}} memory as {{name}} (id {{id}}): {{text}} The user sees it and can remove it.

=== saved-similar ===
Saved to {{scope}} memory as {{name}} (id {{id}}): {{text}} The user sees it and can remove it.
Memory already held memories that look like the same subject:
{{notes}}
If the new one replaces or corrects one of them, the fact is now saved twice: remove the old one with memory_forget, and next time change the existing memory with memory_update — with a new name when the old one no longer fits — instead of saving a second one. If they are separate facts, leave them.

=== known ===
Already in {{scope}} memory as {{name}} (id {{id}}): {{text}} Nothing was added. If the fact has changed, call memory_update on it with the new description and body.

=== updated ===
Changed {{name}} (id {{id}}) in {{scope}} memory: {{text}} (it was: {{previous}}) The user sees the change and can undo it.

=== updated-renamed ===
Changed {{name}} (id {{id}}, it was named {{previousName}}) in {{scope}} memory: {{text}} (it was: {{previous}}) The user sees the change and can undo it.

=== removed ===
Removed {{name}} (id {{id}}) from {{scope}} memory: {{text}} The user sees the removal and can undo it.

=== missing ===
Memory has nothing with the id or name {{id}}. Call memory_read with an empty note for the current memories, their ids and names.

=== empty ===
Write the description: one line saying what the memory holds.

=== read-place ===
Memories in {{scope}} memory ({{path}}):
{{notes}}

=== read-empty ===
(none)

=== note ===
- [{{id}}] {{name}} ({{type}}) — {{text}}

=== note-dated ===
- [{{id}}] {{name}} ({{type}}, saved {{date}}) — {{text}}

=== read-one ===
{{name}} — a {{type}} memory in {{scope}} memory. Id {{id}}, file {{path}}, saved {{saved}}, last changed {{modified}}.
Description: {{text}}

{{body}}

=== read-one-no-body ===
(the description is the whole memory)

=== unknown-date ===
on an unknown day
