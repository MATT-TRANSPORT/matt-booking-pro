import { syncBookingCalendar } from "@/lib/googleCalendar";

export async function syncEditedCompanyBooking(admin: any, id: string, revision: string) {
  const { data: claimed, error } = await admin.from("admin_b2b_calendar_queue")
    .update({ retry_after: new Date(Date.now() + 120_000).toISOString() })
    .eq("booking_id", id).eq("revision", revision).lte("retry_after", new Date().toISOString())
    .select("booking_id").maybeSingle();
  if (error) throw error;
  if (!claimed) return false;

  const result = await syncBookingCalendar(admin, id);
  if (result.error && (result.configured || process.env.MATT_TEST_MODE !== "1")) return false;

  const { data: removed, error: deleteError } = await admin.from("admin_b2b_calendar_queue")
    .delete().eq("booking_id", id).eq("revision", revision).select("booking_id").maybeSingle();
  if (deleteError) throw deleteError;
  if (!removed) {
    // A newer edit was queued while Google was processing this one. Leave it available for retry.
    return false;
  }
  return true;
}

export async function retryEditedCompanyBookings(admin: any) {
  const { data, error } = await admin.from("admin_b2b_calendar_queue")
    .select("booking_id,revision").lte("retry_after", new Date().toISOString()).order("retry_after").limit(10);
  if (error) throw error;
  const results = await Promise.allSettled((data ?? []).map((item: { booking_id: string; revision: string }) =>
    syncEditedCompanyBooking(admin, item.booking_id, item.revision)));
  return { attempted: results.length, synced: results.filter((result) => result.status === "fulfilled" && result.value).length };
}
