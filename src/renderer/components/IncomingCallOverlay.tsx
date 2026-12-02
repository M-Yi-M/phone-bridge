import React from 'react';
import { Phone, PhoneIncoming, PhoneOff } from 'lucide-react';
import { CallRecord } from '../../shared/types';

interface IncomingCallOverlayProps {
  call: CallRecord;
  onRespond: (uid: number, action: 'positive' | 'negative') => void;
}

export const IncomingCallOverlay: React.FC<IncomingCallOverlayProps> = ({ call, onRespond }) => {
  if (call.status !== 'ringing') return null;

  return (
    <div className="fixed bottom-6 right-6 z-50 w-[340px] rounded-2xl bg-[#2a2321]/95 backdrop-blur-md border border-[#f08a6c]/45 shadow-2xl p-4">
      <div className="flex items-center gap-3.5 mb-4">
        <div className="w-11 h-11 rounded-full bg-[#f08a6c]/20 text-[#f08a6c] flex items-center justify-center animate-bounce">
          <PhoneIncoming className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[#f08a6c]">iPhone 来电</div>
          <div className="text-base font-semibold text-white truncate">{call.caller}</div>
          {call.subtitle && <div className="text-xs text-[#b5aca7] truncate">{call.subtitle}</div>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          onClick={() => onRespond(call.uid, 'negative')}
          className="py-2.5 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <PhoneOff className="w-4 h-4" />
          <span>拒接</span>
        </button>
        <button
          onClick={() => onRespond(call.uid, 'positive')}
          className="py-2.5 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
        >
          <Phone className="w-4 h-4" />
          <span>接听</span>
        </button>
      </div>
    </div>
  );
};
