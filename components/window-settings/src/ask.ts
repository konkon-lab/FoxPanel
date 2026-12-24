// 关闭询问是否打开；宿主请求询问时打开(监听仅注册一次，组件重新加载时不重复注册)
import { ref } from 'vue';
import { fox } from '@konkon-lab/foxpanel-window';

export const asking = ref(false);

fox.onCloseAsk(() => { asking.value = true; });
