// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title  BankKeyRegistry
/// @notice [ONEKYC-TOBE] Registri kunci publik enkripsi bank (KF-RP-01, KF-SC-01, KF-SC-02).
/// @dev    Dibuat sebagai kontrak TERPISAH karena sumber KycRegistryV3.sol tidak
///         tersedia. Dengan begitu KycRegistryV3 (pay, totalBill, rabat, gas)
///         tetap identik pada mode as-is dan to-be, sehingga perbandingan adil.
///         Kunci disimpan dalam format DER SubjectPublicKeyInfo (RSA-OAEP).
contract BankKeyRegistry {
    address public regulator;
    mapping(address => bytes) private bankEncPubKey;

    event BankKeyRegistered(address indexed bank, bytes32 keyFingerprint);
    event RegulatorChanged(address indexed previous, address indexed next);

    modifier onlyRegulator() {
        require(msg.sender == regulator, "not regulator");
        _;
    }

    constructor() {
        regulator = msg.sender;
    }

    function setBankEncPubKey(address bank, bytes calldata pubKey) external onlyRegulator {
        require(bank != address(0), "zero address");
        require(pubKey.length > 0, "empty key");
        bankEncPubKey[bank] = pubKey;
        emit BankKeyRegistered(bank, keccak256(pubKey));
    }

    function getBankEncPubKey(address bank) external view returns (bytes memory) {
        return bankEncPubKey[bank];
    }

    function setRegulator(address next) external onlyRegulator {
        require(next != address(0), "zero address");
        emit RegulatorChanged(regulator, next);
        regulator = next;
    }
}
