// #1174: the suite never launches the person's own Claude Code. With one installed, any test that
// boots the plugins would ask it for its models and sign-in — slow, and it writes `.claude` into the
// test home. A test that needs Claude Code names its own stand-in and puts this value back.
process.env.BUFF_CLAUDE_BIN ??= "/nonexistent/buff-test/claude"
