import { DeviceInfo, MockActionType, PhoneNotification } from '../../shared/types';

export class MockDeviceSimulator {
  private uidCounter = 5000;
  private device: DeviceInfo = {
    id: 'mock-iphone-16-pro',
    name: 'iPhone (模拟演示)',
    platform: 'mock',
    connected: true,
    paired: true,
    batteryLevel: 84,
    lastSeenAt: new Date().toISOString(),
    transport: 'mock',
    ancsReady: true
  };

  getDevice(): DeviceInfo {
    return { ...this.device, lastSeenAt: new Date().toISOString() };
  }

  toggleConnect(): DeviceInfo {
    this.device.connected = !this.device.connected;
    this.device.ancsReady = this.device.connected;
    return this.getDevice();
  }

  randomizeBattery(): DeviceInfo {
    const delta = Math.floor(Math.random() * 19) - 9;
    const next = Math.max(8, Math.min(100, (this.device.batteryLevel ?? 80) + delta));
    this.device.batteryLevel = next;
    return this.getDevice();
  }

  createSampleNotification(kind: Extract<MockActionType, 'send_notification' | 'send_sms_otp' | 'send_sms_chat'>): Omit<PhoneNotification, 'read' | 'dismissed'> {
    const uid = ++this.uidCounter;
    const now = new Date().toISOString();

    if (kind === 'send_sms_otp') {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const senders = ['招商银行', '中国移动', 'Apple', '阿里云'];
      const sender = senders[uid % senders.length];
      return {
        uid,
        deviceId: this.device.id,
        appId: 'com.apple.MobileSMS',
        appName: '信息',
        category: 'social',
        title: sender,
        message: `【${sender}】您正在进行安全登录，验证码：${code}，5分钟内有效，请勿泄露给他人。`,
        timestamp: now,
        positiveActionLabel: '查看',
        negativeActionLabel: '清除'
      };
    }

    if (kind === 'send_sms_chat') {
      const messages = [
        { sender: '林小雨', text: '晚上 7 点一起吃火锅吗？我已经订好位置啦。' },
        { sender: '顺丰速运', text: '您的快递已到达小区丰巢快递柜，取件码 482910，请及时领取。' },
        { sender: '陈明', text: 'PPT 终版我刚发到你邮箱了，有空看一下第 6 页的数据。' }
      ];
      const item = messages[uid % messages.length];
      return {
        uid,
        deviceId: this.device.id,
        appId: 'com.apple.MobileSMS',
        appName: '信息',
        category: 'social',
        title: item.sender,
        message: item.text,
        timestamp: now,
        positiveActionLabel: '回复',
        negativeActionLabel: '清除'
      };
    }

    const apps = [
      {
        appId: 'com.tencent.xin',
        appName: '微信',
        category: 'social' as const,
        title: '产品设计群',
        message: '阿杰：新版深色界面太舒服了，大家快来看下效果！'
      },
      {
        appId: 'com.apple.mobilecal',
        appName: '日历',
        category: 'schedule' as const,
        title: '项目评审会',
        message: '15 分钟后开始 · 会议室 B302'
      },
      {
        appId: 'com.alipay.iphoneclient',
        appName: '支付宝',
        category: 'business_finance' as const,
        title: '支付成功提醒',
        message: '你在瑞幸咖啡消费 ¥16.50，当前账户余额充足。'
      }
    ];
    const picked = apps[uid % apps.length];
    return {
      uid,
      deviceId: this.device.id,
      appId: picked.appId,
      appName: picked.appName,
      category: picked.category,
      title: picked.title,
      message: picked.message,
      timestamp: now,
      negativeActionLabel: '清除'
    };
  }

  createSampleIncomingCall(): { uid: number; caller: string; subtitle: string; timestamp: string } {
    const uid = ++this.uidCounter;
    const callers = [
      { caller: '林小雨', subtitle: '上海 · 移动' },
      { caller: '138 0013 8000', subtitle: '北京 · 联通' },
      { caller: '陈明 (产品经理)', subtitle: 'iPhone 手机' }
    ];
    const picked = callers[uid % callers.length];
    return {
      uid,
      caller: picked.caller,
      subtitle: picked.subtitle,
      timestamp: new Date().toISOString()
    };
  }
}
