import React from 'react';
import {
  BatteryCharging,
  Bell,
  Cast,
  FlaskConical,
  MessageSquare,
  PhoneIncoming,
  Power,
  Sparkles
} from 'lucide-react';
import { MockActionType } from '../../shared/types';

interface MockToolbarProps {
  onTrigger: (action: MockActionType) => void;
}

export const MockToolbar: React.FC<MockToolbarProps> = ({ onTrigger }) => {
  const buttons: Array<{ action: MockActionType; label: string; icon: React.ReactNode }> = [
    { action: 'toggle_connect', label: '切连接', icon: <Power className="w-3 h-3" /> },
    { action: 'random_battery', label: '变电量', icon: <BatteryCharging className="w-3 h-3" /> },
    { action: 'send_notification', label: '发通知', icon: <Bell className="w-3 h-3" /> },
    { action: 'send_sms_otp', label: '验证码短信', icon: <Sparkles className="w-3 h-3" /> },
    { action: 'send_sms_chat', label: '普通短信', icon: <MessageSquare className="w-3 h-3" /> },
    { action: 'incoming_call', label: '模拟来电', icon: <PhoneIncoming className="w-3 h-3" /> },
    { action: 'toggle_airplay_client', label: '模拟投屏', icon: <Cast className="w-3 h-3" /> }
  ];

  return (
    <div className="px-4 py-2 bg-[#2e2320] border-b border-[#f08a6c]/25 flex items-center gap-2 flex-wrap">
      <span className="text-[11px] font-semibold text-[#f08a6c] flex items-center gap-1 mr-1">
        <FlaskConical className="w-3.5 h-3.5" />
        <span>模拟调试台</span>
      </span>
      {buttons.map((b) => (
        <button
          key={b.action}
          onClick={() => onTrigger(b.action)}
          className="px-2.5 py-1 rounded-md bg-white/[0.06] hover:bg-[#f08a6c]/20 hover:text-[#fbd2c5] text-[#dfd8d3] text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
        >
          {b.icon}
          <span>{b.label}</span>
        </button>
      ))}
    </div>
  );
};
