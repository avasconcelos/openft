import { expect, it } from "vitest";
import { findBauds } from "./FindRadio";

it("tries the baud set now first, then the usual ones, once each", () => {
  expect(findBauds(19200)).toEqual([19200, 115200, 38400, 9600, 4800]);
  expect(findBauds(57600)).toEqual([57600, 115200, 38400, 19200, 9600, 4800]);
});
