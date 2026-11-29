const status = document.querySelector("[data-passkey-status]");
const supported = typeof window.PublicKeyCredential === "function" &&
  typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" &&
  typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function";

async function send(flow, step, payload) {
  const response = await fetch("/auth/passkey/" + flow + "/" + step, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error ?? "The passkey request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

if (status && supported) {
  for (const action of document.querySelectorAll("[data-passkey]")) {
    const flow = action.dataset.passkey;
    const setup = flow === "setup";
    if (flow !== "register") action.hidden = false;
    let pending = null;
    let codeNotice = null;
    if (setup) {
      codeNotice = document.createElement("p");
      codeNotice.className = "passkey-status";
      codeNotice.hidden = true;
      action.after(codeNotice);
    }
    action.addEventListener("click", async () => {
      action.disabled = true;
      status.hidden = false;
      status.textContent = "";
      try {
        if (setup && !pending) {
          pending = await send(flow, "start", {});
          codeNotice.textContent = "Send this setup code to the person managing Study Tutor. Keep this page open. Code " + pending.code;
          codeNotice.hidden = false;
          action.textContent = "Create passkey after approval";
          return;
        }
        if (setup) await send(flow, "ready", {});
        const { options } = pending ?? await send(flow, "start", {});
        status.textContent = "Waiting for your device…";
        const credential = flow === "login"
          ? await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) })
          : await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) });
        if (!credential) throw new Error("No passkey was selected.");
        await send(flow, "finish", { response: credential.toJSON() });
        if (flow === "register") status.textContent = "Passkey saved. You can use it the next time you sign in.";
        else location.replace("/");
      } catch (error) {
        if (setup && error.status === 400) {
          pending = null;
          codeNotice.hidden = true;
          action.textContent = "Set up your first passkey";
        }
        status.textContent = error.name === "NotAllowedError" ? "The request was cancelled or timed out. Try again." : error.message;
      } finally {
        action.disabled = false;
      }
    });
  }
}
