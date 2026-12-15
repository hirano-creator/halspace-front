-- 普段の打刻で現在地を使うかの部署設定（既定は従来どおり使う）
ALTER TABLE "Department" ADD COLUMN "locationEnabled" BOOLEAN NOT NULL DEFAULT true;
