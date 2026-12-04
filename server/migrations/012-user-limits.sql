-- حدود لكل مستخدم: أقصى خصم على فاتورة البيع، وعدد الأيام المسموح فيها تعديل فاتورة بيع.
ALTER TABLE users ADD COLUMN max_discount_pct REAL NOT NULL DEFAULT 100;
ALTER TABLE users ADD COLUMN edit_days INTEGER NOT NULL DEFAULT 0;
