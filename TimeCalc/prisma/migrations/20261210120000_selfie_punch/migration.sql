-- GPS＋自撮り打刻の部署設定
ALTER TABLE "Department" ADD COLUMN "selfiePunchEnabled" BOOLEAN NOT NULL DEFAULT false;
