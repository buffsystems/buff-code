// A stdio MCP server that cannot start: says why on stderr and exits before answering initialize.
process.stderr.write("starting\nACME_TOKEN is not set\n")
process.exit(2)
