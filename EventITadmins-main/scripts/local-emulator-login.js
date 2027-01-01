const status = document.getElementById("login-status");
const form = document.getElementById("emulator-login-form");
const localHosts = new Set(["localhost", "127.0.0.1"]);

function showError(message) {
    status.textContent = message;
}

if (!localHosts.has(location.hostname)) {
    showError("このローカル専用ログインは localhost でのみ利用できます。");
    form.querySelector("button").disabled = true;
} else {
    try {
        const configModule = await import(`./firebase-config.js?emulator=${Date.now()}`);
        const config = configModule.firebaseConfig;
        if (!config || config.projectId !== "demo-eventitadmins" || config.apiKey !== "fake-api-key") {
            throw new Error("demo-eventitadmins 用のローカル設定が見つかりません。");
        }
        const [appSdk, authSdk] = await Promise.all([
            import("https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js"),
            import("https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js")
        ]);
        const app = appSdk.getApps().length ? appSdk.getApp() : appSdk.initializeApp(config);
        const auth = authSdk.getAuth(app);
        authSdk.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
        await authSdk.setPersistence(auth, authSdk.browserSessionPersistence);
        form.addEventListener("submit", async event => {
            event.preventDefault();
            const button = form.querySelector("button");
            button.disabled = true;
            status.textContent = "Emulatorへログインしています...";
            try {
                const credential = await authSdk.signInWithEmailAndPassword(
                    auth,
                    form.elements.email.value.trim(),
                    form.elements.password.value
                );
                if (!credential.user.emailVerified) {
                    await authSdk.signOut(auth);
                    throw new Error("テスト管理者のメール確認が完了していません。");
                }
                sessionStorage.setItem("eventit_use_firebase_emulators", "1");
                location.replace("./html/home/main.html?emulator=1");
            } catch (error) {
                showError(error.message || "Emulatorログインに失敗しました。");
                button.disabled = false;
            }
        });
    } catch (error) {
        showError(error.message || "ローカルFirebase設定を読み込めません。");
        form.querySelector("button").disabled = true;
    }
}
