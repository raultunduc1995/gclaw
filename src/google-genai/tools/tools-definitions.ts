import { type FunctionDeclaration, Type } from "@google/genai";

export const allDeclarations: FunctionDeclaration[] = [
  {
    name: "bash",
    description:
      "Execute a single bash command string on the local server. Use ./tmp (also set as $TMPDIR) inside the current working directory for temporary files.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: {
          type: Type.STRING,
          description: "The exact bash command line to run.",
        },
        restart: {
          type: Type.BOOLEAN,
          description: "Whether to restart the bash session (clearing all context) before executing this command.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "fetch_url_context",
    description: "Browse a specific URL and extract targeted information based on custom instructions or questions.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: "The full web URL to browse.",
        },
        query: {
          type: Type.STRING,
          description: "Specific questions, focus areas, or instructions on what exact information to extract from the page.",
        },
      },
      required: ["url", "query"],
    },
  },
  {
    name: "schedule_reminder",
    description: "Schedule a future reminder for the user. Gemini will send the description back into the chat at the exact specified time.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        description: {
          type: Type.STRING,
          description: "The instruction or message content for the reminder.",
        },
        trigger_at: {
          type: Type.STRING,
          description: "The exact ISO 8601 timestamp when the reminder should fire (e.g. '2026-06-26T09:00:00.000Z').",
        },
      },
      required: ["description", "trigger_at"],
    },
  },
];
