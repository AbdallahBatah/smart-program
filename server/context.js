// سياق الطلب الحالي (المستخدم الداخل) متاح لكل ما يُستدعى أثناء الطلب، حتى عبر await.
import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage();
export const currentUser = () => requestContext.getStore()?.user || null;
export const currentUserName = () => currentUser()?.name || null;
