import { Option } from "effect";

import { numberBits } from "./bits.ts";

const V4_MAPPED = `${"0".repeat(80)}${"1".repeat(16)}`;

const V6_NETWORK_BITS = 64;

const HEXTETS = 8;

const ipv4Octets = (address: string) => {
  const octets = address.split(".");

  return octets.length === 4 &&
    octets.every((octet) => /^\d{1,3}$/u.test(octet) && Number(octet) <= 255)
    ? Option.some(octets.map(Number))
    : Option.none();
};

const ipv4Bits = (address: string) =>
  ipv4Octets(address).pipe(
    Option.map((octets) => octets.map((octet) => numberBits(octet, 8)).join(""))
  );

const embeddedIpv4 = (address: string) => {
  const start = address.lastIndexOf(":") + 1;

  return address.includes(".")
    ? ipv4Octets(address.slice(start)).pipe(
        Option.map(
          ([a = 0, b = 0, c = 0, d = 0]) =>
            `${address.slice(0, start)}${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`
        )
      )
    : Option.some(address);
};

const splitHextets = (text: string) => (text === "" ? [] : text.split(":"));

const expandHextets = (address: string) => {
  const [head = "", tail, ...extra] = address.split("::");
  const left = splitHextets(head);
  const right = splitHextets(tail ?? "");
  const missing = HEXTETS - left.length - right.length;
  const complete = tail === undefined ? missing === 0 : missing > 0;

  const groups = [
    ...left,
    ...Array.from({ length: Math.max(missing, 0) }, () => "0"),
    ...right,
  ];

  return extra.length === 0 &&
    complete &&
    groups.every((group) => /^[\da-f]{1,4}$/iu.test(group))
    ? Option.some(groups)
    : Option.none();
};

const ipv6Bits = (address: string) =>
  embeddedIpv4(address).pipe(
    Option.flatMap(expandHextets),
    Option.map((groups) =>
      groups.map((group) => numberBits(Number.parseInt(group, 16), 16)).join("")
    ),
    Option.map((bits) =>
      bits.startsWith(V4_MAPPED) ? bits.slice(V4_MAPPED.length) : bits
    )
  );

export const addressBits = (address: string) =>
  address.includes(":") ? ipv6Bits(address) : ipv4Bits(address);

export const visitorNetwork = (address: string) =>
  addressBits(address).pipe(
    Option.map((bits) =>
      bits.length > V6_NETWORK_BITS
        ? `6:${bits.slice(0, V6_NETWORK_BITS)}`
        : `4:${bits}`
    )
  );

export const rangeBits = (cidr: string) => {
  const [address = "", length = ""] = cidr.split("/");

  return addressBits(address).pipe(
    Option.map((bits) => ({
      family: bits.length,
      prefix: bits.slice(0, Number(length)),
    }))
  );
};
