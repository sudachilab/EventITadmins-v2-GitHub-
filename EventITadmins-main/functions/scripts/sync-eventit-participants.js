"use strict";

const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { syncParticipantRecords } = require("../participant-sync");

const EXPECTED_REPOSITORY = "sudachilab/EventITadmins-v2-GitHub-";
const EXPECTED_SOURCE_PROJECT = "eventit-b170f";
const EXPECTED_TARGET_PROJECT = "eventitadmins-87e10";

function assertExecutionIsAuthorized({ dryRun, env = process.env }) {
    if (
        env.GITHUB_ACTIONS !== "true"
        || env.GITHUB_REPOSITORY !== EXPECTED_REPOSITORY
        || env.GITHUB_REF !== "refs/heads/main"
        || (!dryRun && env.PARTICIPANT_SYNC_ENABLED !== "true")
        || !env.GOOGLE_APPLICATION_CREDENTIALS
    ) {
        throw new Error("Execution is not authorized.");
    }
    if (
        env.EVENTIT_SOURCE_PROJECT_ID !== EXPECTED_SOURCE_PROJECT
        || env.EVENTITADMINS_PROJECT_ID !== EXPECTED_TARGET_PROJECT
    ) {
        throw new Error("Project configuration is not authorized.");
    }
    if (env.FIRESTORE_EMULATOR_HOST) {
        throw new Error("Production synchronization must not use an emulator endpoint.");
    }
}

async function main({ dryRun }) {
    assertExecutionIsAuthorized({ dryRun });
    const sourceApp = initializeApp(
        { projectId: EXPECTED_SOURCE_PROJECT },
        "eventit-source-sync"
    );
    const targetApp = initializeApp(
        { projectId: EXPECTED_TARGET_PROJECT },
        "eventitadmins-sync"
    );

    try {
        const sourceDb = getFirestore(sourceApp);
        const targetDb = getFirestore(targetApp);
        const [sourceParticipants, sourceCreatorAuth] = await Promise.all([
            sourceDb.collection("participants").get(),
            sourceDb.collection("creator_auth").get()
        ]);
        const result = await syncParticipantRecords({
            participants: sourceParticipants.docs,
            creatorAuth: sourceCreatorAuth.docs,
            targetDb,
            dryRun
        });
        console.log(JSON.stringify({
            status: dryRun ? "dry_run" : "ok",
            participants_created: result.participants_created,
            participants_skipped: result.participants_skipped,
            participants_would_create: result.participants_would_create,
            creator_auth_created: result.creator_auth_created,
            creator_auth_skipped: result.creator_auth_skipped,
            creator_auth_would_create: result.creator_auth_would_create,
            synced_at: result.synced_at
        }));
    } finally {
        await Promise.all([deleteApp(sourceApp), deleteApp(targetApp)]);
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const dryRun = args.length === 1 && args[0] === "--dry-run";
    if (args.length > 0 && !dryRun) {
        console.error("Participant sync failed; details suppressed to protect source data.");
        process.exitCode = 1;
    } else {
        main({ dryRun }).catch(() => {
            console.error("Participant sync failed; details suppressed to protect source data.");
            process.exitCode = 1;
        });
    }
}

module.exports = { assertExecutionIsAuthorized };
