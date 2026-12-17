'use client';

import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import type { PublicVehicleFacts as Vehicle } from '@/lib/gateway/lead-link';

function ringgit(amount: number) {
  return `RM ${amount.toLocaleString('en-MY')}`;
}

export function PublicVehicleFacts({ contactId }: { contactId: string }) {
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setVehicle(null);
    setMessage('');
    setBusy(true);
    try {
      const res = await fetch(`/api/team/contact-vehicle/${encodeURIComponent(contactId)}`, { cache: 'no-store' });
      const data = await res.json() as { vehicle?: Vehicle | null; error?: string };
      if (!res.ok) throw new Error(data.error || 'Listing lookup failed.');
      setVehicle(data.vehicle ?? null);
      if (!data.vehicle) setMessage('No current public listing for the linked car.');
    } catch {
      setMessage('Could not check the public listing. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const publicUrl = vehicle && /^https?:\/\//i.test(vehicle.listing_url) ? vehicle.listing_url : null;
  const price = vehicle?.price_myr ? ringgit(vehicle.price_myr) : 'Price on request';
  const monthly = vehicle?.monthly_myr ? `${ringgit(vehicle.monthly_myr)}/month estimated` : '';
  const available = vehicle?.status === 'available';

  async function copyFacts() {
    if (!vehicle || !available || !publicUrl) return;
    try {
      await navigator.clipboard.writeText([
        vehicle.label,
        `Public listing price: ${price}`,
        monthly,
        publicUrl,
      ].filter(Boolean).join('\n'));
      toast.success('Listing details copied');
    } catch {
      toast.error('Could not copy listing details');
    }
  }

  return (
    <section className="my-4 space-y-2 border-y border-border py-3" aria-label="Public vehicle listing">
      <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>
        {busy ? 'Checking…' : vehicle ? 'Refresh public listing' : 'Check public listing'}
      </Button>
      {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
      {vehicle && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">{vehicle.label}</p>
          <p className="capitalize">{vehicle.status}</p>
          <p>{price}</p>
          {monthly && <p className="text-xs text-muted-foreground">{monthly}</p>}
          {available && publicUrl && (
            <Button size="sm" variant="ghost" onClick={copyFacts}>Copy listing details</Button>
          )}
        </div>
      )}
    </section>
  );
}
