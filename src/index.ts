import { version as packageVersion } from "../package.json";

// Keep the JSON import out of public declarations for NodeNext consumers.
export const version: string = packageVersion;
