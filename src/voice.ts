/**
 * Voice notes. Couples in India often prefer to talk rather than type. The browser streams
 * microphone audio over WebSocket; Workers AI (Deepgram Nova-3) transcribes it; the page puts
 * the text in the chat box so the couple can check it before sending.
 *
 * Kept as its own small agent (same instance name as the visitor's InquiryAgent) so the
 * experimental voice API stays isolated from the chat agent.
 */
import { Agent, type Connection } from "agents";
import { withVoiceInput, WorkersAINova3STT } from "agents/voice";
import { track } from "./metrics";

const VoiceInput = withVoiceInput(Agent);

/** Wedding words a general speech model often mishears. */
const KEYTERMS = ["haldi", "mehendi", "sangeet", "baraat", "pheras", "shaadi", "roka", "sagai", "lehenga", "Udaipur", "Jodhpur", "Pushkar"];

export class VoiceNoteAgent extends VoiceInput<Env> {
  transcriber = new WorkersAINova3STT(this.env.AI, { keyterms: KEYTERMS, language: "multi" });

  private utterances = 0;

  /** Cap a session so a forgotten open mic does not run up the bill. */
  beforeCallStart(_connection: Connection): boolean {
    this.utterances = 0;
    return true;
  }

  onTranscript(_text: string, connection: Connection) {
    this.utterances++;
    if (this.utterances === 1) track(this.env, "voice_note", `demo-${this.name}`, this.name);
    if (this.utterances > 40) connection.close(1000, "Voice note limit reached");
  }
}
