=== cut-lines ===
Only the first {{kept}} of the {{lines}} lines of this index are loaded: a chat gets at most {{limit}} lines, and the rest ({{cut}}) was cut. The memories past the cut are kept: read the whole list with memory_read and an empty note when the task may need them. To bring the index toward {{target}} lines, merge memories that state the same fact — not those that merely share a subject — into one. Remove a memory only when it is wrong now, never to make room.

=== cut-size ===
Only the first {{kept}} of the {{lines}} lines of this index are loaded: a chat gets at most {{limit}} bytes of it, the index is {{bytes}}, and the rest ({{cut}} lines) was cut. The memories past the cut are kept: read the whole list with memory_read and an empty note when the task may need them. To make the index fit, cut long descriptions down to one short line each, moving the detail into the body, and merge memories that state the same fact — not those that merely share a subject — into one. Remove a memory only when it is wrong now, never to make room.

=== over-lines ===
The index of {{scope}} memory is now {{lines}} lines, over the {{limit}} a chat gets: the lines past the limit are not loaded, but those memories are kept — memory_read with an empty note lists them all. Before going on, read that list and merge memories that state the same fact — not those that merely share a subject — into one, toward {{target}} lines: carry every detail of the others into one with memory_update, then remove the others with memory_forget. Remove nothing else unless it is wrong now, never to make room; if the index is still over after that, leave it and go on.

=== over-size ===
The index of {{scope}} memory is now {{bytes}} bytes, over the {{limit}} a chat gets: the lines past the limit are not loaded, but those memories are kept — memory_read with an empty note lists them all. Before going on, read that list, cut long descriptions to one short line each with memory_update, moving the detail into the body, and merge memories that state the same fact — not those that merely share a subject — into one: carry every detail of the others into one, then remove the others with memory_forget. Remove nothing else unless it is wrong now, never to make room; if the index is still over after that, leave it and go on.

=== near ===
The index of {{scope}} memory is close to what a chat gets: {{lines}} of {{maxLines}} lines, {{bytes}} of {{maxBytes}} bytes. When this task allows, shorten long descriptions and merge memories that state the same fact — not those that merely share a subject — into one, toward about {{target}} lines. Remove a memory only when it is wrong now, never to make room.

=== long ===
{{count}} of the index lines of {{scope}} memory are {{warn}} characters or longer. An index line is the memory's name and description; keep each within {{soft}} characters — move the detail into the body with memory_update.
