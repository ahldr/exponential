"use strict";

const token = document.querySelector("#token");
const status = document.querySelector("#status");
const commands = document.querySelector("#commands");

async function call(method) {
  const response = await fetch("/api", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token.value}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, id: 1 }),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const result = await response.json();
  if (result.error) throw new Error(result.error.message);
  return result.result;
}

document.querySelector("#connect").addEventListener("click", async () => {
  commands.replaceChildren();
  status.textContent = "Connecting…";
  try {
    await call("system.ping");
    const result = await call("system.commands");
    for (const command of result.commands) {
      const item = document.createElement("li");
      item.textContent = command;
      commands.append(item);
    }
    status.textContent = "Connected";
  } catch (error) {
    status.textContent = `Disconnected: ${error.message}`;
  }
});
