import { Phone, PhoneOff, X } from 'lucide-react';
import { useState } from 'react';
import { CallObserverWidget } from './CallObserverWidget';
import { acceptCall, declineCall } from '@/lib/api/calls';

interface IncomingCallData {
  callId: string;
  callerName: string;
}

export function IncomingCallModal({
  incomingCall,
  onClose
}: {
  incomingCall: IncomingCallData | null;
  onClose: (declinedCallId?: string) => void;
}) {
  const [activeCallId, setActiveCallId] = useState<string | null>(null);

  if (!incomingCall) return null;

  if (activeCallId) {
    return (
      <CallObserverWidget
        callId={activeCallId}
        businessName={incomingCall.callerName || 'Business'}
        mode="incoming"
        onClose={() => { setActiveCallId(null); onClose(); }}
      />
    );
  }

  const handleAccept = async () => {
    try {
      await acceptCall(incomingCall.callId);
      setActiveCallId(incomingCall.callId);
    } catch (error) {
      console.error('Error accepting call:', error);
    }
  };

  const handleDecline = async () => {
    try {
      await declineCall(incomingCall.callId);
      onClose(incomingCall.callId);
    } catch (error) {
      console.error('Error declining call:', error);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl bg-card p-6 shadow-lg">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#3f8274]">
              <Phone size={20} className="text-white" />
            </div>
            <div>
              <h2 className="text-lg font-bold">Incoming Call</h2>
              <p className="text-sm text-muted-foreground">
                {incomingCall.callerName || 'Unknown caller'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className="grid h-6 w-6 place-items-center rounded-full text-muted-foreground hover:bg-muted"
          >
            <X size={14} />
          </button>
        </div>

        <p className="mb-4 text-xs text-muted-foreground">Your AI agent will take the call for you</p>

        <div className="flex justify-center gap-4">
          <button
            type="button"
            onClick={handleDecline}
            className="flex items-center gap-2 rounded-lg bg-[#b44343] px-6 py-3 text-sm font-bold text-white hover:bg-[#9c3838]"
          >
            <PhoneOff size={16} /> Decline
          </button>
          <button
            type="button"
            onClick={handleAccept}
            className="flex items-center gap-2 rounded-lg bg-[#3f8274] px-6 py-3 text-sm font-bold text-white hover:bg-[#356c61]"
          >
            <Phone size={16} /> Accept
          </button>
        </div>
      </div>
    </div>
  );
}