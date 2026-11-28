// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

/// @title SepoliaWgmbForwarder
/// @notice Recovery contract for ONE address on Sepolia: 0x4A74DB9c9cE285960d01B53a626945DDd100e8d8.
/// That is WGMB on GembaBlockchain testnet (CREATE of the founder 0x5578…a5dC at nonce 109). On 28.11.2026 a wallet on
/// the wrong network sent 2 SepoliaETH to the same address on Sepolia, where it had no code. Deployed from the founder
/// at nonce 109 on Sepolia, this contract lands on exactly that address and:
///   - in its constructor sends everything already there to OWNER;
///   - forwards every future ETH payment (plain transfer or any call, e.g. deposit()) to OWNER;
///   - lets anyone push ETH that arrived without running code (selfdestruct, coinbase) or ERC-20 tokens to OWNER.
/// Nobody can send anything anywhere else: there is no owner, no setter, no upgrade. A forward that fails never reverts
/// the deposit's sender into a loss — the ETH stays here and sweep() delivers it later.
contract SepoliaWgmbForwarder {
    address public constant OWNER = 0x8eB8Bf106EbC9834a2586D04F73866C7436Ce298;

    event Forwarded(address indexed from, uint256 amount, bool ok);

    constructor() payable {
        _push();
    }

    receive() external payable {
        _push();
    }

    fallback() external payable {
        _push();
    }

    /// @notice Sends the whole ETH balance to OWNER. Anyone may call.
    function sweep() external {
        _push();
    }

    /// @notice Sends this contract's whole balance of an ERC-20 token to OWNER. Anyone may call.
    function sweepToken(address token) external {
        (bool ok, bytes memory r) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", address(this)));
        if (!ok || r.length < 32) return;
        uint256 bal = abi.decode(r, (uint256));
        if (bal == 0) return;
        (ok, r) = token.call(abi.encodeWithSignature("transfer(address,uint256)", OWNER, bal));
        require(ok && (r.length == 0 || abi.decode(r, (bool))), "token transfer failed");
    }

    function _push() private {
        uint256 bal = address(this).balance;
        if (bal == 0) return;
        (bool ok, ) = OWNER.call{value: bal}("");
        emit Forwarded(msg.sender, bal, ok);
    }
}
