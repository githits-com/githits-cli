import { createDiffieHellman } from "node:crypto";
import { join } from "node:path";
import { Entry } from "@napi-rs/keyring";
import { DBusError, type MessageBus, sessionBus } from "dbus-native";

const DESTINATION = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const SERVICE_INTERFACE = "org.freedesktop.Secret.Service";
const ITEM_INTERFACE = "org.freedesktop.Secret.Item";
const METHOD_TIMEOUT_MS = 2_000;

// Secret Service uses RFC 2409 section 6.2. Bun does not expose this group by name.
const MODP_1024_PRIME = Buffer.from(
  "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD1" +
    "29024E088A67CC74020BBEA63B139B22514A08798E3404DD" +
    "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245" +
    "E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE65381" +
    "FFFFFFFFFFFFFFFF",
  "hex",
);

/** Clear inactive Linux entries and return the reason each remaining account needs attention. */
export async function clearLinuxKeychainWithoutPrompt(
  service: string,
  accounts: readonly string[],
): Promise<Map<string, "prompt" | "duplicate">> {
  const bus = await connectSecretService();
  const needsAttention = new Map<string, "prompt" | "duplicate">();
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
    return needsAttention;
  }
  try {
    for (const account of accounts) {
      try {
        const reason = await deleteUniqueItem(bus, service, account);
        if (reason) needsAttention.set(account, reason);
      } catch {
        // Try the other account even if one connected-store call fails.
      }
    }
    return needsAttention;
  } finally {
    await bus.close();
  }
}

async function connectSecretService(): Promise<MessageBus | undefined> {
  const bus = await connectSessionBus();
  if (!bus) return undefined;
  try {
    // Match keyring initialization without reading or transferring any secrets.
    const publicKey = createDiffieHellman(MODP_1024_PRIME, 2).generateKeys();
    const [, session] = await bus.invoke<[unknown, string]>({
      destination: DESTINATION,
      path: SERVICE_PATH,
      interface: SERVICE_INTERFACE,
      member: "OpenSession",
      signature: "sv",
      body: ["dh-ietf1024-sha256-aes128-cbc-pkcs7", ["ay", publicKey]],
    });
    if (session !== "/") return bus;
  } catch {
    // The provider did not establish a Secret Service session.
  }
  await bus.close();
  return undefined;
}

async function connectSessionBus(): Promise<MessageBus | undefined> {
  const runtimeDir =
    process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.geteuid?.()}`;
  const address = process.env.DBUS_SESSION_BUS_ADDRESS;
  const endpoints = address
    ? address.split(";").map((busAddress) => ({ busAddress }))
    : [{ socket: join(runtimeDir, "bus") }];
  for (const endpoint of endpoints) {
    let bus: MessageBus | undefined;
    try {
      // Await Hello directly so a timeout rejects instead of throwing from
      // dbus-native's automatic Hello callback.
      bus = sessionBus({
        ...endpoint,
        direct: true,
        timeout: METHOD_TIMEOUT_MS,
      });
      const connection = bus.connection;
      connection.on("error", () => connection.stream.destroy());
      bus.name = await bus.invokeDbus<string>({ member: "Hello" });
      return bus;
    } catch {
      bus?.connection.stream.destroy();
      await bus?.close();
    }
  }
  return undefined;
}

async function deleteUniqueItem(
  bus: MessageBus,
  service: string,
  account: string,
): Promise<"prompt" | "duplicate" | undefined> {
  const [unlocked, locked] = await bus.invoke<[string[], string[]]>({
    destination: DESTINATION,
    path: SERVICE_PATH,
    interface: SERVICE_INTERFACE,
    member: "SearchItems",
    signature: "a{ss}",
    body: [{ service, username: account }],
  });
  if (unlocked.length + locked.length > 1) return "duplicate";
  if (locked.length) return "prompt";
  if (!unlocked.length) return undefined;

  // The N-API delete can unlock a newly locked item and run a confirmation
  // prompt. Use the item path directly and leave any prompt untouched.
  try {
    const prompt = await bus.invoke<string>({
      destination: DESTINATION,
      path: unlocked[0],
      interface: ITEM_INTERFACE,
      member: "Delete",
    });
    return prompt !== "/" ? "prompt" : undefined;
  } catch (error) {
    if (
      error instanceof DBusError &&
      error.dbusName === "org.freedesktop.Secret.Error.IsLocked"
    ) {
      return "prompt";
    }
    throw error;
  }
}
