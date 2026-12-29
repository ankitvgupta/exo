import { join } from "node:path";

export default {
  main: {
    resolve: {
      alias: { "../demo/fake-inbox": join(process.env.EXO_VERIFY_INPUTS, "inbox.json") },
    },
  },
  preload: {},
  renderer: {},
};
