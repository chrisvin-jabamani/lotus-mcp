declare module "node-mic" {
  import { Readable } from "stream";

  interface MicOptions {
    rate?: number;
    channels?: number;
    fileType?: string;
    device?: string;
    endian?: "big" | "little";
    bitwidth?: number;
    encoding?: string;
    debug?: boolean;
  }

  class Mic {
    constructor(options?: MicOptions);
    start(): void;
    stop(): void;
    pause(): void;
    resume(): void;
    getAudioStream(): Readable;
  }

  export = Mic;
}
