import { redirect } from "next/navigation";

// The day-one Integration Hub (a prototype index of the part demos) is
// retired: /hub now sends everyone to the real games lobby at /account.
export default function HubPage() {
  redirect("/account");
}
