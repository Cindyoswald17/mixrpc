// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title MixRPCRegistry — on-chain attestation registry for MixRPC routing proof
/// @notice Records attestations that a MixRPC proof bundle existed at a point
/// in time: the keccak256 hash of the recorded proof files, the hash of the
/// testnet transaction that was broadcast through the Nym mixnet, and the
/// mixnet exit IPv4 the RPC endpoint saw. The attester must sign the
/// attestation digest with the same key that sends the transaction
/// (ecrecover check), so an entry cannot be forged for another attester.
///
/// What this proves: this exact proof bundle hash, broadcast tx hash and
/// exit IP were committed on BSC testnet by this attester at this timestamp,
/// and cannot be quietly rewritten afterwards.
/// What it does NOT prove: that the proof contents are true. Anyone can
/// attest any hash. Truth comes from re-running the proof (the page and
/// scripts let judges do that); the registry only anchors it in time.
/// Testnet only. No funds, no admin, no upgrade path.
contract MixRPCRegistry {
    struct Attestation {
        address attester;
        bytes32 proofHash;
        bytes32 broadcastTxHash;
        uint32 exitIpv4;
        uint64 timestamp;
    }

    Attestation[] public attestations;

    event Attested(
        uint256 indexed id,
        address indexed attester,
        bytes32 proofHash,
        bytes32 broadcastTxHash,
        uint32 exitIpv4,
        uint64 timestamp
    );

    /// @notice Record an attestation. The signature must recover to msg.sender
    /// over the EIP-191 digest of
    /// keccak256(abi.encodePacked(proofHash, broadcastTxHash, exitIpv4, msg.sender)).
    function attest(
        bytes32 proofHash,
        bytes32 broadcastTxHash,
        uint32 exitIpv4,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external returns (uint256 id) {
        bytes32 inner = keccak256(
            abi.encodePacked(proofHash, broadcastTxHash, exitIpv4, msg.sender)
        );
        bytes32 digest = keccak256(
            abi.encodePacked("\x19Ethereum Signed Message:\n32", inner)
        );
        require(ecrecover(digest, v, r, s) == msg.sender, "bad attestation signature");
        id = attestations.length;
        attestations.push(
            Attestation(msg.sender, proofHash, broadcastTxHash, exitIpv4, uint64(block.timestamp))
        );
        emit Attested(id, msg.sender, proofHash, broadcastTxHash, exitIpv4, uint64(block.timestamp));
    }

    function count() external view returns (uint256) {
        return attestations.length;
    }
}
