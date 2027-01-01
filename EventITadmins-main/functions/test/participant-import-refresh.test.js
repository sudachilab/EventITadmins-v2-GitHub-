"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { refreshParticipantListAfterImport } = require("../../js/home/participant-import.mjs");

test("participant list refresh succeeds only when the refresh completes", async () => {
    let refreshCount = 0;
    const refreshed = await refreshParticipantListAfterImport(async () => {
        refreshCount += 1;
        return true;
    });

    assert.equal(refreshed, true);
    assert.equal(refreshCount, 1);
});

test("participant list refresh failure is reported separately from import success", async () => {
    assert.equal(await refreshParticipantListAfterImport(async () => false), false);
    assert.equal(await refreshParticipantListAfterImport(undefined), false);
    assert.equal(await refreshParticipantListAfterImport(async () => {
        throw new Error("list refresh failed");
    }), false);
});
