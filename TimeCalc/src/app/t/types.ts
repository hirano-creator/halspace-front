// NFCタグ打刻（/t）まわりの共有型（Route Handler / クライアント両方から使う）

/** POST /api/nfc/punch の応答 */
export type NfcPunchResponse =
  | {
      status: "punched";
      userName: string;
      departmentName: string;
      punchedLabel: string;
      punchedTime: string;
      lateMinutes: number;
      /** 通信できずに控えた打刻を、後から送って登録した */
      delayed?: boolean;
    }
  /** 直近2分以内に打刻済みなので打たなかった（もう一度打つなら force） */
  | { status: "recent"; userName: string; punchedLabel: string; punchedTime: string }
  /** 外出中なので、退勤してよいか本人の確認が要る（confirm で送り直す） */
  | { status: "confirmOut"; userName: string }
  /** 未登録のタグ。管理者なら部署を選んで登録できる */
  | {
      status: "unregistered";
      uid: string;
      canRegister: boolean;
      departments: { id: string; name: string }[];
    }
  /** 端末キーが無効（解除済み・別の端末で登録し直した・退職など）。ログインからやり直す */
  | { status: "deviceInvalid"; error: string }
  | { status: "error"; error: string };

/** POST /api/nfc/devices の応答 */
export type NfcDeviceResponse =
  | { ok: true; deviceKey: string; userName: string }
  | { ok: false; error: string };

/** POST /api/nfc/tags の応答 */
export type NfcTagRegisterResponse = { ok: true; label: string; departmentName: string } | { ok: false; error: string };
