import { useEffect, useState } from 'react';
import { Redirect, Route, Switch } from 'wouter';
import { CallsPage } from '@/individual/pages/CallsPage';
import { ClaimDetailPage } from '@/individual/pages/ClaimDetailPage';
import { ClaimsPage } from '@/individual/pages/ClaimsPage';
import { ContactsPage } from '@/individual/pages/ContactsPage';
import { ContactDetailPage } from '@/individual/pages/ContactDetailPage';
import { PoliciesPage } from '@/individual/pages/PoliciesPage';
import { PolicyDetailPage } from '@/individual/pages/PolicyDetailPage';
import { AdminApp } from '@/individual/admin/AdminApp';
import { IncomingCallModal } from '@/individual/components/IncomingCallModal';
import { LiveQuestionModal } from '@/individual/components/LiveQuestionModal';
import { CallObserverWidget } from '@/individual/components/CallObserverWidget';
import { usePresence } from '@/hooks/usePresence';
import { toast } from '@/hooks/use-toast';
import { publishCallStatus } from '@/lib/callStatusBus';

export default function IndividualApp() {
  const [incomingCall, setIncomingCall] = useState<{ callId: string; callerName: string } | null>(null);
  const [liveQuestion, setLiveQuestion] = useState<{ queryId: string; callId: string; question: string; urgent: boolean } | null>(null);
  // The agent asked to patch the owner into a live call. The widget joins the call and shows the request.
  const [handoffCall, setHandoffCall] = useState<{ callId: string; contactName: string; handoff: { id: string; reason?: string; summary?: string } } | null>(null);

  // Opened from the push notification: /calls?handoff=<id>&call=<id>
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const handoffId = p.get('handoff');
    const callId = p.get('call');
    if (handoffId && callId) {
      setHandoffCall({ callId, contactName: 'your call', handoff: { id: handoffId, reason: 'ClaimMate asked you to join' } });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // Enable presence for individual users to get call status updates and live questions
  usePresence(
    (event) => {
      console.log('Incoming call received:', event);
      setIncomingCall({
        callId: event.callId,
        callerName: event.callerName,
      });
    },
    (event) => {
      console.log('Call status update:', event);
      // Publish to the bus so observer widgets can react
      publishCallStatus(event.callId, event.status);
    },
    (event) => {
      console.log('Live question received:', event);
      setLiveQuestion({
        queryId: event.queryId,
        callId: event.callId,
        question: event.question,
        urgent: event.urgent,
      });
    },
    (event) => {
      console.log('Post-call question received:', event);
      toast({
        title: 'ClaimMate has a question',
        description: event.question,
      });
    },
    (event) => {
      // The agent placed (scheduled call) or answered (auto-answer) a call by itself.
      toast({
        title: event.direction === 'outbound' ? 'ClaimMate is calling' : 'ClaimMate answered a call',
        description:
          event.direction === 'outbound'
            ? `${event.contactName ?? 'A contact'}${event.title ? ` — ${event.title}` : ''}. Open Calls to watch the transcript.`
            : `${event.contactName ?? 'An insurer'} called. Open Calls to watch the transcript.`,
      });
    },
    (event) => {
      setHandoffCall({
        callId: event.callId,
        contactName: event.contactName || 'the insurer',
        handoff: { id: event.handoffId, reason: event.reason, summary: event.summary },
      });
    },
    (event) => {
      // Agent completed a call
      toast({
        title: 'ClaimMate call completed',
        description: `ClaimMate finished a call with ${event.contactName || 'an insurer'}. Outcome: ${event.outcome || 'unknown'}`,
      });
    },
    (event) => {
      const p = event.payload ?? {};
      toast({
        title: p.title || 'ClaimMate',
        description: p.body || event.kind.replace(/_/g, ' '),
      });
      window.dispatchEvent(new CustomEvent('claimmate:notification', { detail: event }));
    }
  );

  return (
    <>
      <Switch>
        <Route path="/claims"   component={ClaimsPage} />
        <Route path="/claims/:claimId" component={ClaimDetailPage} />
        <Route path="/calls"    component={CallsPage} />
        <Route path="/contacts" component={ContactsPage} />
        <Route path="/contacts/:id" component={ContactDetailPage} />
        <Route path="/policies" component={PoliciesPage} />
        <Route path="/policies/:policyId" component={PolicyDetailPage} />
        <Route path="/admin" component={AdminApp} />
        <Route path="/admin/*" component={AdminApp} />
        <Route path="/"         component={() => <Redirect to="/claims" />} />
      </Switch>

      {incomingCall && (
        <IncomingCallModal
          incomingCall={incomingCall}
          onClose={(declinedCallId) => {
            setIncomingCall(null);
            // If the declined call matches the observer widget, close it
            if (declinedCallId && handoffCall?.callId === declinedCallId) {
              setHandoffCall(null);
            }
          }}
        />
      )}

      {liveQuestion && (
        <LiveQuestionModal
          key={liveQuestion.queryId}
          liveQuestion={liveQuestion}
          onClose={() => setLiveQuestion(null)}
        />
      )}

      {handoffCall && (
        <CallObserverWidget
          key={handoffCall.handoff.id}
          callId={handoffCall.callId}
          businessName={handoffCall.contactName}
          mode="outgoing"
          incomingHandoff={handoffCall.handoff}
          onClose={() => setHandoffCall(null)}
        />
      )}
    </>
  );
}
