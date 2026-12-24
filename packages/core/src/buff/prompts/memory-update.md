Change one memory: its name, description and body. Its id, the day it was saved and the chat it came from stay as they were; the user sees the change and can undo it.

Call it when a saved fact has changed, when a memory proved wrong or out of date, or when what you are about to save belongs to a memory that already exists — instead of saving a second one on the same subject. A change of fact that makes the memory's name wrong is still one update, with a new name — never memory_forget followed by memory_save, which throws away the memory's id and history. When nothing in the memory is worth keeping, call memory_forget instead.

id — the memory's id or its current name, as the memory index and memory_read show them.
name — the name the memory has after the change. Repeat the current name to keep it; give a new short kebab-case name, after the subject and not the value, when the current one no longer fits what the memory says. A name another memory already holds gets a number added.
description — the new one-line description, in the language of the user's own messages in this chat; keep it in step with the body, and when the memory records how the user wants to be answered or the work done, keep that request in the line in full, not its topic.
body — the whole new body. It replaces the old one, so read the memory first (memory_read) and repeat what still holds; same shape as in memory_save, dates as absolute dates.
