const status = document.querySelector("#phone-status");
const start = document.querySelector("#phone-start");
const approval = document.querySelector("#phone-approval");

function message(text) {
  status.hidden = !text;
  status.textContent = text;
}

async function send(action, data = {}) {
  const response = await fetch("/auth/phone/" + action, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Phone sign-in failed.");
  return result;
}

if (start) {
  const display = document.querySelector("#phone-qr");
  let generation = 0;
  start.addEventListener("click", async () => {
    const current = ++generation;
    start.disabled = true;
    display.hidden = true;
    try {
      const { token, image, code, seconds, first } = await send("start");
      const end = Date.now() + seconds * 1000;
      display.querySelector("img").src = image;
      document.querySelector("#phone-code").textContent = "Code to enter on your phone: " + code;
      display.hidden = false;
      start.textContent = "Generate a new QR code";
      start.disabled = false;
      message(first ? "First-time setup requires approval. Keep this page open." : "Scan with your phone to approve this sign-in.");
      while (current === generation && Date.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 2200));
        if (current !== generation) return;
        const result = await send("claim", { token });
        if (result.ok) { location.replace("/"); return; }
      }
      if (current === generation) {
        display.hidden = true;
        message("The QR code expired. Generate a new one.");
      }
    } catch (error) {
      if (current === generation) { display.hidden = true; message(error.message); }
    } finally {
      if (current === generation) start.disabled = false;
    }
  });
}

if (approval) {
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const button = approval.querySelector("button");
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    button.disabled = true;
    message("Scan a new QR code from the computer.");
  }
  approval.addEventListener("submit", async event => {
    event.preventDefault();
    const code = new FormData(approval).get("code");
    button.disabled = true;
    let finished = false;
    try {
      if (typeof window.PublicKeyCredential?.parseRequestOptionsFromJSON !== "function" ||
        typeof window.PublicKeyCredential?.parseCreationOptionsFromJSON !== "function") {
        throw new Error("Open the QR link in a browser that supports passkeys.");
      }
      const { options, register } = await send("options", { token, code });
      message("Confirm on this phone.");
      const credential = register
        ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) })
        : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
      if (!credential) throw new Error("No passkey was selected.");
      await send("approve", { token, code, response: credential.toJSON() });
      finished = true;
      approval.hidden = true;
      message("Sign-in approved. Return to your computer.");
    } catch (error) {
      message(error.name === "NotAllowedError" ? "The request was cancelled or timed out. Try again." : error.message);
    } finally {
      if (!finished) button.disabled = false;
    }
  });
}
