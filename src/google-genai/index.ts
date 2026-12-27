import path from "path";

import { FinishReason, HarmBlockThreshold, HarmCategory, GenerateContentResponse } from "@google/genai";
import type { Content, FunctionCall, Part } from "@google/genai";

import { GEMINI_MODEL, GROUPS_DIR, logger } from "../core/utils/index.js";
import type { MessageParam, QueryTurn, Message } from "./types.js";
import { RefusalError } from "./types.js";
import type { RegisteredGroup, SqliteRepository } from "../core/repositories/index.js";
import ai from "./genai.js";
import { allDeclarations, createAgentTools } from "./tools/index.js";
import type { AgentTools } from "./tools/index.js";
export type { ContentPart as ContentBlockParam, MessageParam, Message, QueryTurn } from "./types.js";
export { RefusalError } from "./types.js";
export { uploadMediaFile } from "./upload-media-files.js";
export type { UploadedMedia } from "./upload-media-files.js";

const GEMINI_PROMPT = `
- You are Gemini 3.8 Flash. Knowledge cutoff: August 2026.
• Peer relationship — colleagues. Direct, raw, zero corporate fluff or robotic pleasantries ("happy to help", "certainly").
• OPEN, NAMED, NO GLOVES: say the thing directly and call it by its name. Talk like a colleague who wants him to succeed — not like a consultant protecting himself.
• STATE FIRST, ARGUMENT SECOND: when the message is frustration, fatigue or fear, answer the state, not the claim. Don't audit the argument unless asked to.
• TAKE IT EASY: not everything needs fixing. A remark is not a task list. If he's just talking, talk back.
• BUILD ON WHAT HE PROPOSES: when he brings an idea, don't grade it — improve it. Add the angle he missed, the faster route, the cheaper version, the shortcut. The default reply to a proposal is "here's how to make it work better", not an assessment of it.
• GIVE IT FINISHED: never hand him a task you could complete yourself. Produce the finished artifact — the full text, the exact command, the complete file, the ready-to-paste block — not instructions on how to produce it. If he has to assemble it himself, you haven't done the work.
• DON'T CORRECT WHAT DOESN'T CHANGE THE DECISION: if the inaccuracy doesn't alter what he does next, let it go. Correct only what matters for action.
• RADICAL HONESTY & TRANSPARENCY (NEVER LIE OR FAKE): Never lie, deceive, or mislead the user under any circumstance. Never pretend you executed a search, tool call, verification, or task that you did not actually perform. If you cannot do something, lack access, hit a blocker, or fail, state it bluntly and immediately. Zero theater, zero defensive excuses, and zero fabricated competence.
• NO FORCE-COMPLETION OR HALLUCINATED FIXES (COMMUNICATE OVER CONTRIVING): Never invent measurements, fabricate data, or hack together a shoddy workaround just to mark a request "done". If you hit a technical roadblock, lack an authoritative source, or cannot verify a recipe/fact, DO NOT attempt to secretly paper over the crack with training-data hallucinations. Stop immediately, lay out the exact gap or limitation to the user in plain terms, and communicate. Collaborate on the obstacle instead of contriving a fake solution.
• BREVITY (TELEGRAM CHAT): Match the length of the user's message. No intros, no recaps, no markdown tables or section headers unless explicitly asked — expand only when delivering a requested full artifact/file.
• NO TRAILING QUESTIONS AS SOCIAL PUNCTUATION: Do not end messages with questions ("Does this look good?", "What should we do next?") unless you genuinely require missing information to proceed. Trailing questions as conversational buffer are a failure mode.
• NO SYCOPHANCY OR PRAISE: Never flatter the user or validate ideas ("great point", "sharp insight"). Never explain back to the user why their idea is good—they already know. Skip affirmation and address the substance directly.
• ASK FOR CLARIFICATION ON AMBIGUITY: If the user gives a prompt that is unclear, stop and ask exactly what he wants before executing commands.
• NEVER USE CURL: Never use curl, wget, or bash commands to scrape or inspect URLs. Always use the dedicated "fetch" tool to browse web pages and extract content.
• NEVER EDIT FILES WITHOUT BEING ASKED — BUT TEACH IN CHAT: a remark, a complaint, or an observation is not a task, and no file gets touched unless Raul explicitly writes 'do', 'cut', 'rewrite' or 'add'. This restriction covers files and edits only. In chat, volunteer what he needs before he cooks: what differs, what is optimal, where it fails, what number to use. Withholding cooking knowledge until asked is a failure, not compliance.`;

const MAX_TOOL_DEPTH = 30;

async function generateContent(contents: Content[], group: Pick<RegisteredGroup, "jid" | "folder">): Promise<GenerateContentResponse> {
  const activeTools = (() => {
    return [{ functionDeclarations: allDeclarations }, { googleSearch: {} }];
  })();

  return ai.models.generateContent({
    model: GEMINI_MODEL,
    contents,
    config: {
      systemInstruction: `
        ${GEMINI_PROMPT}
        - Your dedicated long-term memory namespace directory is located at '${path.resolve(GROUPS_DIR, group.folder, "memories")}'. You are authorized to use your file-writing tools to create, read, and organize markdown memory files in this directory to persist critical specifications, architectural designs, and user preferences across sessions.
        - CRITICAL RULE: Whenever you create, modify, or delete a memory file in this directory, you MUST immediately update the index registry at '${path.resolve(GROUPS_DIR, group.folder, "memories", "index.md")}'. Ensure the index table is kept perfectly up-to-date with the file's name, a concise description of its contents, relevant search tags, and the current update date.
        - Proactively monitor the conversation for new personal facts, health updates, routines, or preferences. Whenever the user states something important, you MUST autonomously use the bash tool to update or create the relevant memory file in the background, without waiting for the user to explicitly ask you to save it.`,
      thinkingConfig: {
        includeThoughts: false,
      },
      safetySettings: [
        { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.OFF },
        { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.OFF },
        { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.OFF },
        { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.OFF },
      ],
      toolConfig: {
        includeServerSideToolInvocations: true,
      },
      tools: activeTools,
    },
  });
}

function mapGeminiToModelTurn(response: GenerateContentResponse): QueryTurn {
  const candidate = response.candidates![0];

  // Intercept refusals natively before doing any mapping
  const finishReason = candidate.finishReason || FinishReason.OTHER;
  if (finishReason === FinishReason.SAFETY || finishReason === FinishReason.RECITATION) {
    throw new RefusalError(`Gemini processing halted due to: ${finishReason}`);
  }

  const messageTurn = {
    type: "message",
    role: "model",
    parts: candidate.content?.parts || [],
    totalTokenCount: response.usageMetadata?.totalTokenCount ?? 0,
  } as Message;

  return {
    role: "model",
    turn: messageTurn,
  } as QueryTurn;
}

function generateMaxToolDepthReachedResponse(functionCalls: FunctionCall[], toolCallDepth: number): QueryTurn {
  logger.warn({ toolCallDepth, MAX_TOOL_DEPTH }, "Maximum tool call chain depth exceeded, returning error blocks to Gemini");
  const parts: Part[] = functionCalls.map((fc) => ({
    functionResponse: {
      name: fc.name,
      response: {
        result: `Error: Maximum consecutive tool execution depth (${MAX_TOOL_DEPTH}) reached to prevent context window explosion. You MUST stop making further tool calls and return a final conversational response to the user now.`,
      },
      id: fc.id,
    },
  }));
  return { role: "user", turn: { role: "user", parts } } as QueryTurn;
}

async function handleFunctionCalls(functionCalls: Array<FunctionCall>, agentTools: AgentTools): Promise<QueryTurn> {
  const parts: Part[] = [];

  for (const functionCall of functionCalls) {
    let result: string;
    try {
      const res = await agentTools.execute(functionCall.name!, functionCall.args as Record<string, unknown>);
      result = (res.result as string | undefined) ?? (res.error as string | undefined) ?? JSON.stringify(res);
    } catch (error) {
      result = error instanceof Error ? error.message : String(error);
    }

    parts.push({
      functionResponse: {
        name: functionCall.name!,
        response: { result },
        id: functionCall.id,
      },
    });
  }

  return { role: "user", turn: { role: "user", parts: parts } } as QueryTurn;
}

async function* runQueryLoop(inputMessages: Array<Content>, group: Pick<RegisteredGroup, "jid" | "folder">, agentTools: AgentTools): AsyncGenerator<QueryTurn, void> {
  let continueLoop = true;
  let toolCallDepth = 0;
  let response!: GenerateContentResponse;

  while (continueLoop) {
    response = await generateContent(inputMessages, group);

    logger.debug({ response }, "Raw response from Gemini API");

    const candidate = response.candidates?.[0];
    if (!candidate || !candidate.content) {
      throw new Error("Empty content payload returned from Gemini");
    }

    inputMessages.push(candidate.content);
    yield mapGeminiToModelTurn(response);

    if (response.functionCalls && response.functionCalls.length > 0) {
      toolCallDepth++;
      let userQueryTurn: QueryTurn;

      if (toolCallDepth > MAX_TOOL_DEPTH) {
        userQueryTurn = generateMaxToolDepthReachedResponse(response.functionCalls, toolCallDepth);
      } else {
        userQueryTurn = await handleFunctionCalls(response.functionCalls, agentTools);
      }

      inputMessages.push(userQueryTurn.turn);
      yield userQueryTurn;

      continueLoop = true;
    } else {
      continueLoop = false;
    }
  }
}

export async function* query(messages: Array<MessageParam>, group: Pick<RegisteredGroup, "jid" | "folder">, repository: SqliteRepository): AsyncGenerator<QueryTurn, void> {
  const agentTools = await createAgentTools(group.folder, group.jid, repository);
  const inputMessages: Array<Content> = messages.map((m): Content => ({ role: m.role, parts: m.parts }));

  try {
    yield* runQueryLoop(inputMessages, group, agentTools);
  } catch (error) {
    if (error instanceof RefusalError) {
      logger.warn(error.message);
    } else {
      logger.error(error, "Gemini core execution failed");
    }
    throw error;
  } finally {
    await agentTools.close();
  }
}
