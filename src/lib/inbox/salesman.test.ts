import { describe, expect, it } from "vitest";

import { numberKey, OLD_NUMBER, staffName } from "./salesman";

const numbers = [{ session_id: "s1", label: "Aiman" }];

describe("numberKey", () => {
  it("files a chat under its linked number", () => {
    expect(numberKey({ wa_session_id: "s1" }, numbers)).toBe("s1");
  });

  it("groups chats left on an unlinked number", () => {
    expect(numberKey({ wa_session_id: "gone" }, numbers)).toBe(OLD_NUMBER);
  });

  it("leaves chats on no staff number out", () => {
    expect(numberKey({ wa_session_id: null }, numbers)).toBeNull();
  });
});

describe("staffName", () => {
  const team = [
    { user_id: "o", full_name: "", account_role: "owner" },
    { user_id: "a", full_name: "Aiman", account_role: "agent" },
  ];
  const words = { boss: "Boss", former: "Former staff" };

  it("names the sender", () => {
    expect(staffName("a", team, words)).toBe("Aiman");
  });

  it("calls an unnamed owner the boss", () => {
    expect(staffName("o", team, words)).toBe("Boss");
  });

  it("marks a sender whose login is gone", () => {
    expect(staffName("x", team, words)).toBe("Former staff");
  });

  it("says nothing before the team has loaded", () => {
    expect(staffName("a", [], words)).toBeNull();
  });
});
