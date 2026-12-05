-- الصيدلاني يعدّل سعر المادة في فاتورة البيع (أقل أو أكثر): تُضاف الصلاحية الجديدة للصيادلة الحاليين.
UPDATE users SET permissions_json = replace(permissions_json, '["sales"', '["sales","price_edit"')
WHERE role = 'pharmacist' AND permissions_json LIKE '["sales"%' AND permissions_json NOT LIKE '%price_edit%';
