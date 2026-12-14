import { join } from "node:path";
import { Entry } from "@napi-rs/keyring";
import { DBusError, type MessageBus, sessionBus } from "dbus-native";

const DESTINATION = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const SERVICE_INTERFACE = "org.freedesktop.Secret.Service";
const ITEM_INTERFACE = "org.freedesktop.Secret.Item";
const METHOD_TIMEOUT_MS = 2_000;

/** Clear inactive Linux entries and return the accounts that need interactive cleanup. */
export async function clearLinuxKeychainWithoutPrompt(
  service: string,
  accounts: readonly string[],
): Promise<Set<string>> {
  const bus = await connectSecretService();
  const needsUnlock = new Set<string>();
  if (!bus) {
    for (const account of accounts) {
      try {
        new Entry(service, account, {
          linux: { store: "keyutils" },
        }).deleteCredential();
      } catch {
        // The inactive kernel keyring cleanup is best effort too.
      }
    }
    return needsUnlock;
  }
  try {
    for (const account of accounts) {
      try {
        if (await needsPromptToDelete(bus, service, account)) {
          needsUnlock.add(account);
        }
      } catch {
        // Try the other account even if one connected-store call fails.
      }
    }
    return needsUnlock;
  } finally {
    await bus.close();
  }
}

async function connectSecretService(): Promise<MessageBus | undefined> {
  let bus: MessageBus | undefined;
  try {
    const runtimeDir =
      process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.geteuid?.()}`;
    const address = process.env.DBUS_SESSION_BUS_ADDRESS;
    bus = sessionBus({
      ...(address
        ? { busAddress: address }
        : { socket: join(runtimeDir, "bus") }),
      timeout: METHOD_TIMEOUT_MS,
    });
    const connection = bus.connection;
    connection.on("error", () => connection.stream.destroy());
    // Let D-Bus find or activate the service. No secrets need to be exchanged.
    await bus.invokeDbus({
      member: "StartServiceByName",
      signature: "su",
      body: [DESTINATION, 0],
    });
    return bus;
  } catch {
    await bus?.close();
    return undefined;
  }
}

async function needsPromptToDelete(
  bus: MessageBus,
  service: string,
  account: string,
): Promise<boolean> {
  const [unlocked, locked] = await bus.invoke<[string[], string[]]>({
    destination: DESTINATION,
    path: SERVICE_PATH,
    interface: SERVICE_INTERFACE,
    member: "SearchItems",
    signature: "a{ss}",
    body: [{ service, username: account }],
  });
  if (unlocked.length + locked.length !== 1) return false;
  if (locked.length) return true;

  // The N-API delete can unlock a newly locked item and run a confirmation
  // prompt. Use the item path directly and leave any prompt untouched.
  try {
    const prompt = await bus.invoke<string>({
      destination: DESTINATION,
      path: unlocked[0],
      interface: ITEM_INTERFACE,
      member: "Delete",
    });
    return prompt !== "/";
  } catch (error) {
    if (
      error instanceof DBusError &&
      error.dbusName === "org.freedesktop.Secret.Error.IsLocked"
    ) {
      return true;
    }
    throw error;
  }
}
