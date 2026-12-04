// شاشة الدخول، وبطاقة إدارة المستخدمين والصلاحيات في التعريفات.
import { api } from './api.js';
import { h, toast, setChildren } from './ui.js';

export const session = { user: null, has_users: false, permissions: {}, roles: {}, brand: {} };
export const can = (perm) => !session.has_users || !perm || !!session.user?.permissions.includes(perm);

export async function loadSession() {
  Object.assign(session, await api.get('/api/me'));
  return session;
}

// شاشة الدخول تغطي البرنامج كله.
export function loginScreen() {
  const username = h('input', { type: 'text', class: 'ltr', autocomplete: 'username', placeholder: 'اسم الدخول' });
  const password = h('input', { type: 'password', class: 'ltr', autocomplete: 'current-password', placeholder: 'كلمة المرور' });
  const error = h('p', { class: 'ai-error', hidden: true });
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.post('/api/login', { username: username.value, password: password.value });
      location.reload();
    } catch (err) {
      error.hidden = false;
      error.textContent = err.message;
      password.select();
    }
  };
  const logo = session.brand?.logo;
  document.body.replaceChildren(h('div', { class: 'login' },
    h('form', { class: 'login-card', onsubmit: submit },
      logo ? h('img', { class: 'login-logo', src: logo, alt: '' }) : h('div', { class: 'login-mark' }, '+'),
      h('h1', {}, session.brand?.name || 'نظام الصيدلية'),
      h('p', { class: 'muted' }, 'سجّل الدخول للمتابعة'),
      h('label', {}, 'اسم الدخول', username), h('label', {}, 'كلمة المرور', password), error,
      h('button', { class: 'btn primary', type: 'submit' }, 'دخول'))));
  username.focus();
}

// أول تشغيل على الخادم: لا يفتح البرنامج قبل إنشاء حساب المدير.
export function setupScreen() {
  const username = h('input', { type: 'text', class: 'ltr', autocomplete: 'username', placeholder: 'اسم الدخول بالإنجليزية، مثال: admin' });
  const name = h('input', { type: 'text', placeholder: 'الاسم الظاهر على الفواتير' });
  const password = h('input', { type: 'password', class: 'ltr', autocomplete: 'new-password', placeholder: 'كلمة المرور، 6 خانات على الأقل' });
  const code = h('input', { type: 'password', class: 'ltr', autocomplete: 'off', placeholder: 'رمز الإعداد (SETUP_CODE)' });
  const error = h('p', { class: 'ai-error', hidden: true });
  const submit = async (e) => {
    e.preventDefault();
    try {
      await api.post('/api/setup', { username: username.value, name: name.value, password: password.value, setup_code: code.value });
      location.reload();
    } catch (err) {
      error.hidden = false;
      error.textContent = err.message;
    }
  };
  document.body.replaceChildren(h('div', { class: 'login' },
    h('form', { class: 'login-card', onsubmit: submit },
      h('div', { class: 'login-mark' }, '+'),
      h('h1', {}, 'إعداد البرنامج'),
      h('p', { class: 'muted' }, 'أنشئ حساب المدير. بعدها يصبح الدخول إلزامياً، ومن حسابك تضيف باقي المستخدمين.'),
      h('label', {}, 'اسم الدخول', username), h('label', {}, 'الاسم', name), h('label', {}, 'كلمة المرور', password),
      session.setup_code_required ? h('label', {}, 'رمز الإعداد', code) : null, error,
      h('button', { class: 'btn primary', type: 'submit' }, 'إنشاء حساب المدير'))));
  username.focus();
}

// بطاقة المستخدمين: إنشاء أول مدير، ثم إضافة وتعديل المستخدمين وصلاحياتهم.
export function usersCard() {
  const box = h('div', {});
  const card = h('section', { class: 'card', style: 'grid-column: 1 / -1' }, h('h3', {}, 'المستخدمون والصلاحيات'), box);

  function form(user, onDone) {
    const isSetup = !session.has_users;
    const username = h('input', { type: 'text', class: 'ltr', value: user?.username || '', disabled: !!user, placeholder: 'مثال: sara' });
    const name = h('input', { type: 'text', value: user?.name || '', placeholder: 'الاسم الظاهر على الفواتير' });
    const password = h('input', { type: 'password', class: 'ltr', autocomplete: 'new-password', placeholder: user ? 'اتركها فارغة لتبقى كما هي' : '6 خانات على الأقل' });
    const role = h('select', { disabled: isSetup }, ...Object.entries(session.roles).map(([v, r]) => h('option', { value: v, selected: (user?.role || (isSetup ? 'admin' : 'pharmacist')) === v }, r.label)));
    const active = h('input', { type: 'checkbox', checked: user ? user.is_active : true });
    const maxDiscount = h('input', { type: 'text', inputMode: 'decimal', class: 'num ltr', value: user ? user.max_discount_pct : 100 });
    const editDays = h('input', { type: 'text', inputMode: 'numeric', class: 'num ltr', value: user ? Math.min(user.edit_days, 3650) : 0 });
    const perms = h('div', { class: 'perm-grid' });
    let chosen = new Set(user ? user.permissions : session.roles[role.value]?.permissions || []);
    const drawPerms = () => setChildren(perms, ...Object.entries(session.permissions).map(([key, label]) =>
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: role.value === 'admin' || chosen.has(key), disabled: role.value === 'admin',
        onchange: (e) => { if (e.target.checked) chosen.add(key); else chosen.delete(key); } }), ` ${label}`)));
    role.onchange = () => { chosen = new Set(session.roles[role.value].permissions); drawPerms(); };
    drawPerms();
    const save = async () => {
      const body = { username: username.value, name: name.value, password: password.value, role: role.value, permissions: [...chosen], is_active: active.checked, max_discount_pct: maxDiscount.value, edit_days: editDays.value };
      try {
        if (isSetup) {
          await api.post('/api/setup', body);
          toast('أُنشئ حساب المدير. الدخول أصبح إلزامياً لكل المستخدمين.');
          setTimeout(() => location.reload(), 900);
          return;
        }
        if (user) await api.put(`/api/users/${user.id}`, body);
        else await api.post('/api/users', body);
        toast(user ? `حُفظ المستخدم «${body.name}»` : `أُضيف المستخدم «${body.name}»`);
        onDone();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    return h('div', { class: 'user-form' },
      h('div', { class: 'fields' },
        h('div', { class: 'field w3' }, h('label', {}, 'اسم الدخول'), username),
        h('div', { class: 'field w3' }, h('label', {}, 'الاسم'), name),
        h('div', { class: 'field w3' }, h('label', {}, 'كلمة المرور'), password),
        h('div', { class: 'field w3' }, h('label', {}, 'الدور'), role),
        isSetup ? null : h('div', { class: 'field w3' }, h('label', {}, 'أقصى خصم على فاتورة البيع %'), maxDiscount),
        isSetup ? null : h('div', { class: 'field w3' }, h('label', {}, 'أيام تعديل فاتورة البيع'), editDays, h('div', { class: 'hint' }, '0 = في يومها فقط. المدير بلا حدود.'))),
      isSetup ? null : perms,
      user ? h('label', { class: 'check' }, active, ' الحساب فعّال') : null,
      h('div', { style: 'display:flex;gap:8px;margin-top:10px' },
        h('button', { class: 'btn primary', type: 'button', onclick: save }, isSetup ? 'حفظ حساب المدير' : 'حفظ المستخدم'),
        isSetup ? null : h('button', { class: 'btn', type: 'button', onclick: onDone }, 'تراجع')));
  }

  async function draw() {
    if (window.__DEMO__) return setChildren(box, h('p', { class: 'muted' }, 'المستخدمون والصلاحيات وشاشة الدخول تعمل في البرنامج الفعلي على Replit.'));
    if (!session.has_users) {
      return setChildren(box, h('p', { class: 'ai-summary warn' }, 'البرنامج الآن بلا مستخدمين، وأي شخص يفتحه يستطيع كل شيء. أنشئ حساب المدير ليصبح الدخول إلزامياً.'), form(null, draw));
    }
    try {
      const users = await api.get('/api/users');
      setChildren(box,
        h('table', { class: 'mini' }, h('tbody', {}, ...users.map((u) => h('tr', {},
          h('td', {}, h('b', {}, u.name)), h('td', { class: 'ltr' }, u.username), h('td', {}, h('span', { class: `tag ${u.role === 'admin' ? 'info' : 'ok'}` }, u.role_label)),
          h('td', {}, u.is_active ? '' : h('span', { class: 'tag off' }, 'موقوف')),
          h('td', { class: 'muted' }, u.role === 'admin' ? 'كل الصلاحيات' : u.permissions.map((p) => session.permissions[p]?.split(' ')[0]).join('، ')),
          h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => setChildren(box, form(u, draw)) }, 'تعديل')))))),
        h('button', { class: 'btn', type: 'button', style: 'margin-top:10px', onclick: () => setChildren(box, form(null, draw)) }, 'إضافة مستخدم'));
    } catch (err) {
      setChildren(box, h('p', { class: 'muted' }, err.message));
    }
  }
  draw();
  return card;
}
