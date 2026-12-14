import { describe, expect, test } from "bun:test"
import { CompactionPart, Message, ProviderID, ToolResultPart } from "@opencode/ai"
import { Image } from "@opencode/core/image"
import { boundImages, unsupportedParts, withOpening } from "@opencode/core/session/model-request"

const capabilities = (input: string[]) => ({ tools: true, input, output: ["text"] })

describe("SessionModelRequest.unsupportedParts", () => {
  test("replaces unsupported user media with a visible error", () => {
    const messages = unsupportedParts(
      [
        Message.user([
          Message.text("Describe these files"),
          { type: "media", mediaType: "image/png", data: "aGVsbG8=", filename: "logo.png" },
          { type: "media", mediaType: "application/pdf", data: "JVBERg==", filename: "document.pdf" },
        ]),
      ],
      capabilities(["text"]),
    )

    expect(messages[0]?.content).toEqual([
      Message.text("Describe these files"),
      Message.text('ERROR: Cannot read "logo.png" (this model does not support image input). Inform the user.'),
      Message.text('ERROR: Cannot read "document.pdf" (this model does not support pdf input). Inform the user.'),
    ])
  })

  test("replaces unsupported media nested in tool results", () => {
    const messages = unsupportedParts(
      [
        Message.tool(
          ToolResultPart.make({
            id: "call_1",
            name: "read",
            result: {
              type: "content",
              value: [
                { type: "text", text: "Image read successfully" },
                { type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "logo.png" },
              ],
            },
          }),
        ),
      ],
      capabilities(["text"]),
    )

    expect(messages[0]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Image read successfully" },
          {
            type: "text",
            text: 'ERROR: Cannot read "logo.png" (this model does not support image input). Inform the user.',
          },
        ],
      },
    })
  })

  test("preserves supported media", () => {
    const message = Message.user({ type: "media", mediaType: "image/png", data: "aGVsbG8=" })
    expect(unsupportedParts([message], capabilities(["text", "image"]))[0]?.content).toEqual(message.content)
  })
})

// #1034: the pictures of one request share a budget; the newest keep their place.
describe("SessionModelRequest.boundImages", () => {
  const picture = (name: string, bytes: number) =>
    ({ type: "media", mediaType: "image/png", data: "a".repeat(bytes), filename: name }) as const
  const file = (name: string, bytes: number) =>
    ({ type: "file", uri: `data:image/png;base64,${"a".repeat(bytes)}`, mime: "image/png", name }) as const
  const note = (name: string) =>
    `[The image "${name}" was removed to fit the request size and is no longer visible. Do not make claims about its contents from memory. If needed, read the file again or ask the user to attach it again.]`

  test("under the budget nothing changes", () => {
    const messages = [Message.user([Message.text("look"), picture("a.png", 400), picture("b.png", 600)])]
    expect(boundImages(messages, 1_000)).toBe(messages)
  })

  test("the default budget leaves room under a 7.5 MiB request body", () => {
    expect(Image.DEFAULT_MAX_REQUEST_BASE64_BYTES).toBe(5 * 1024 * 1024)
    const messages = [Message.user([picture("a.png", 3 * 1024 * 1024), picture("b.png", 3 * 1024 * 1024)])]
    expect(boundImages(messages)[0]?.content).toEqual([Message.text(note("a.png")), picture("b.png", 3 * 1024 * 1024)])
  })

  test("the newest pictures stay, the oldest give way to a note with the file name; text is untouched", () => {
    const messages = [
      Message.user([Message.text("first"), picture("first.png", 500)]),
      Message.assistant("looking"),
      Message.user([Message.text("second"), picture("second.png", 500)]),
      Message.user([Message.text("third"), picture("third.png", 500)]),
    ]
    const result = boundImages(messages, 1_000)

    expect(result[0]?.content).toEqual([Message.text("first"), Message.text(note("first.png"))])
    expect(result[1]).toEqual(messages[1])
    expect(result[2]?.content).toEqual(messages[2]?.content)
    expect(result[3]?.content).toEqual(messages[3]?.content)
  })

  test("every picture older than the first one that does not fit gives way, however small", () => {
    const result = boundImages(
      [Message.user([picture("small.png", 10), picture("large.png", 900), picture("newest.png", 500)])],
      1_000,
    )
    expect(result[0]?.content).toEqual([
      Message.text(note("small.png")),
      Message.text(note("large.png")),
      picture("newest.png", 500),
    ])
  })

  test("a picture larger than the whole budget gives way even when it is the newest", () => {
    const result = boundImages([Message.user([picture("old.png", 10), picture("huge.png", 2_000)])], 1_000)
    expect(result[0]?.content).toEqual([Message.text(note("old.png")), Message.text(note("huge.png"))])
  })

  test("a picture without a name is still noted", () => {
    const result = boundImages(
      [Message.user([{ type: "media", mediaType: "image/png", data: "a".repeat(900) }, picture("new.png", 900)])],
      1_000,
    )
    expect(result[0]?.content[0]).toEqual(
      Message.text(
        "[An image was removed to fit the request size and is no longer visible. Do not make claims about its contents from memory. If needed, read the file again or ask the user to attach it again.]",
      ),
    )
  })

  test("pictures in tool results share the budget with attached ones; other files stay", () => {
    const pdf = {
      type: "file",
      uri: `data:application/pdf;base64,${"a".repeat(5_000)}`,
      mime: "application/pdf",
      name: "doc.pdf",
    } as const
    const result = boundImages(
      [
        Message.user([Message.text("redraw"), picture("source.png", 600)]),
        Message.tool(
          ToolResultPart.make({
            id: "call_1",
            name: "read",
            result: {
              type: "content",
              value: [
                { type: "text", text: "Image read successfully" },
                file("first.png", 800),
                pdf,
                file("second.png", 300),
              ],
            },
          }),
        ),
      ],
      1_000,
    )

    expect(result[0]?.content).toEqual([Message.text("redraw"), Message.text(note("source.png"))])
    expect(result[1]?.content[0]).toMatchObject({
      type: "tool-result",
      result: {
        type: "content",
        value: [
          { type: "text", text: "Image read successfully" },
          { type: "text", text: note("first.png") },
          pdf,
          file("second.png", 300),
        ],
      },
    })
  })
})

// Buff (#1137): the content of instruction files and of memory opens the first user message.
describe("SessionModelRequest.withOpening", () => {
  const OPENING = "<loaded-context>\nrules\n</loaded-context>"
  const first = Message.make({
    id: "msg_1",
    role: "user",
    content: [Message.text("Hello"), Message.text("second part")],
  })
  const reply = Message.assistant("Hi")
  const bytes = (message: Message | undefined) => JSON.stringify(message)

  test("the block is the first part of the first user message; the message's own content follows untouched", () => {
    const [opened, ...rest] = withOpening([first, reply, Message.user("Again")], OPENING)
    expect(opened?.content).toEqual([Message.text(OPENING), Message.text("Hello"), Message.text("second part")])
    expect(opened?.id).toBe(first.id)
    expect(opened?.role).toBe("user")
    expect(rest).toEqual([reply, Message.user("Again")])
  })

  test("nothing to deliver — the messages are the same objects", () => {
    const messages = [first, reply]
    expect(withOpening(messages, "")).toBe(messages)
  })

  // What a provider caches is the request prefix: the opened message must be the same bytes on every
  // request of the chat, however much history follows it.
  test("the opened message is byte-identical on every turn as history grows", () => {
    const turns = [
      [first],
      [first, reply, Message.user("Again")],
      [
        first,
        reply,
        Message.user("Again"),
        Message.assistant("Sure"),
        Message.system("The instructions changed"),
        Message.user("More"),
      ],
    ]
    const opened = turns.map((turn) => bytes(withOpening(turn, OPENING)[0]))
    expect(new Set(opened).size).toBe(1)
    // Later messages are never touched: only the first user message carries the block.
    for (const turn of turns) expect(withOpening(turn, OPENING).slice(1)).toEqual(turn.slice(1))
  })

  test("after a provider's own checkpoint the block goes to the first user message after it", () => {
    const checkpoint = Message.assistant(CompactionPart.make({ provider: ProviderID.make("openai"), encrypted: "checkpoint" }))
    const opened = withOpening([checkpoint, Message.user("After")], OPENING)
    expect(opened[0]).toBe(checkpoint)
    expect(opened[1]?.content).toEqual([Message.text(OPENING), Message.text("After")])
    // No user message yet — the block is a user message of its own, right after the checkpoint.
    const continuing = withOpening([checkpoint, reply], OPENING)
    expect(continuing.map((message) => message.role)).toEqual(["assistant", "user", "assistant"])
    expect(continuing[1]?.content).toEqual([Message.text(OPENING)])
  })

  test("empty history (a size estimate) carries the block as a user message", () => {
    expect(withOpening([], OPENING).map((message) => [message.role, message.content])).toEqual([
      ["user", [Message.text(OPENING)]],
    ])
  })
})
