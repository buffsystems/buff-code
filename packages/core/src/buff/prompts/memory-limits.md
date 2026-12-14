=== cut-lines ===
Only the first {{kept}} of the {{lines}} lines of this index are loaded: a chat gets at most {{limit}} lines, and the rest ({{cut}}) was cut. Read the whole list with memory_read and an empty note. Then shorten the index to {{target}} lines or fewer: merge memories on one subject into one, and remove those that no longer hold.

=== cut-size ===
Only the first {{kept}} of the {{lines}} lines of this index are loaded: a chat gets at most {{limit}} bytes of it, the index is {{bytes}}, and the rest ({{cut}} lines) was cut. Read the whole list with memory_read and an empty note. Then shorten the index: cut long descriptions down to one short line each, merge memories on one subject into one, and remove those that no longer hold — until it is {{target}} lines or fewer and fits.

=== over-lines ===
The index of {{scope}} memory is now {{lines}} lines, over the {{limit}} a chat gets: the lines past the limit are not loaded, so those memories are not seen. Before going on, bring it down to {{target}} lines or fewer: read the list with memory_read and an empty note, merge memories on one subject into one with memory_update, and remove with memory_forget those that no longer hold.

=== over-size ===
The index of {{scope}} memory is now {{bytes}} bytes, over the {{limit}} a chat gets: the lines past the limit are not loaded, so those memories are not seen. Before going on, bring it down: read the list with memory_read and an empty note, cut long descriptions to one short line each with memory_update, merge memories on one subject into one, and remove with memory_forget those that no longer hold — until it is {{target}} lines or fewer and fits.

=== near ===
The index of {{scope}} memory is close to what a chat gets: {{lines}} of {{maxLines}} lines, {{bytes}} of {{maxBytes}} bytes. When this task allows, merge memories on one subject and remove those that no longer hold, down to about {{target}} lines.

=== long ===
{{count}} of the index lines of {{scope}} memory are {{warn}} characters or longer. An index line is the memory's name and description; keep each within {{soft}} characters — move the detail into the body with memory_update.
