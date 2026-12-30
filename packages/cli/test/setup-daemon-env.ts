import { inject } from "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    fxgraphDaemonLock?: string;
  }
}

const daemonLock = inject("fxgraphDaemonLock");
if (process.env.FXGRAPH_NO_DAEMON !== "1") {
  if (daemonLock) {
    process.env.FXGRAPH_DAEMON_LOCK = daemonLock;
  } else {
    // テスト用デーモン起動に失敗・スキップされた場合でも、開発者個人の常駐デーモンへ誤接続しないよう明示的に隔離する。
    process.env.FXGRAPH_NO_DAEMON = "1";
  }
}
