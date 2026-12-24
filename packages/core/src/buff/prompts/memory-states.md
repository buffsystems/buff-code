=== paused-tool ===
Memory is paused in this chat by the user, so nothing was read or changed. Do not retry, and do not work around it by reading or writing the memory files yourself. Go on without memory; if the task cannot be done without it, tell the user that memory is paused here.

=== read-only ===
Nothing was changed: {{scope}} memory cannot be written to right now (its directory, {{path}}, is read-only). Reading memory still works. Do not retry and do not write the file by another route; tell the user that this was not saved and why.

=== paused-note ===
# Memory is paused

The user has paused memory in this chat. Do not call the memory tools. Do not apply, quote, compare against or mention anything that came from memory — including the memory index and any memories already loaded earlier in this chat; treat that content as if it were not here. Save nothing. If the user asks you to remember or recall something, tell them memory is paused in this chat. The instruction files (AGENTS.md) are not memory and still apply.

=== paused-now ===
The user has just paused memory in this chat. From this point on do not call the memory tools and do not use anything that came from memory, including what was loaded earlier in this chat. Nothing is saved while the pause lasts.

=== resumed-now ===
The user has just switched memory back on in this chat. The memory tools work again and the memory index applies again: carry out its standing requests from the next reply on. What was said while memory was paused was not saved; memories may have changed meanwhile, so read a background memory with memory_read before relying on it.

=== background-denied ===
This call is denied: it needs a person to confirm it, and no one can answer during a background memory pass. Do not retry it and do not look for another route; go on without it.
