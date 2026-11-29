import { config } from "../config";
import { fakeServices } from "./fake";
import { realServices } from "./real";
import type { Services } from "./types";

export function services(): Services {
  return config.fake ? fakeServices : realServices;
}
