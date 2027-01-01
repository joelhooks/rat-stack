import { Context } from "effect";

export class TimingReply extends Context.Service<TimingReply, number>()(
  "@rat-stack/voice/timing-reply/TimingReply"
) {}
