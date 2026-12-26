# What the user set in the visuals

The user has interacted with visuals drawn in this chat. Each line is the current state one visual reported after their clicks. Use it when it bears on what they ask next — it is what they are looking at now. Do not mention these lines unless asked.

{{items}}
---item---
- {{plugin}}: {{text}}
---failed---
# Visuals that did not draw

These visuals from your previous answer did not draw in the user's app: the user saw the block's code with a failure note instead. Each line is the plugin and the error its view gave. If the user reports it, asks about it, or asks for the visual again, fix exactly this cause and write the whole corrected block again; do not guess at other reasons (size, "heaviness"). Do not bring it up when their message is about something else.

{{items}}
---failed-item---
- {{plugin}}: {{error}}
