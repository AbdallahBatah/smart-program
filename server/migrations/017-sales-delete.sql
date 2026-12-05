-- الصيدلاني يحذف فاتورة المبيعات: تُضاف الصلاحية الجديدة للصيادلة الحاليين.
UPDATE users SET permissions_json = replace(permissions_json, '["sales"', '["sales","sales_delete"')
WHERE role = 'pharmacist' AND permissions_json LIKE '["sales"%' AND permissions_json NOT LIKE '%sales_delete%';
