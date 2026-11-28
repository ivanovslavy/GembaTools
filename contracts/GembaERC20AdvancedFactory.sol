// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./GembaERC20Advanced.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./fees/FeeVoucher.sol";

/**
 * @title GembaERC20AdvancedFactory
 * @notice Factory for deploying advanced ERC20 tokens with tax, presale, and a launch anti-bot guard.
 *         v2 (28.11.2026): no ban list; the guard is fixed at creation and capped (see GembaERC20Advanced);
 *         every token creates its own Uniswap-V2 pool on this network's venue.
 *
 * Created via GembaTools — https://gembatools.io
 */
contract GembaERC20AdvancedFactory is ReentrancyGuard, FeeVoucher {
    struct CreateParams {
        string name;
        string symbol;
        uint8 decimals;
        uint256 totalSupply;
        uint256 presaleAmount;
        address taxReceiver;
        uint16 buyTax;
        uint16 sellTax;
        uint16 transferTax;
        bool taxOnBuy;
        bool taxOnSell;
        bool taxOnTransfer;
        uint32 antiBotDuration;      // seconds, 0..900
        uint16 antiBotMaxWalletBps;  // 0..300 (0 = no limit)
        uint16 antiBotSellBurnBps;   // 0..5000 (0 = none)
    }

    string public constant VERSION = "2.0.0";

    /// @notice The Uniswap-V2 venue every token's pool is created on.
    address public immutable v2Factory;
    address public immutable weth;

    address public owner;
    address public feeRecipient;

    address[] public deployedContracts;

    event ContractDeployed(address indexed contractAddress, address indexed tokenOwner, string name, string symbol);
    event OwnerChanged(address indexed oldOwner, address indexed newOwner);
    event FeeRecipientChanged(address indexed oldRecipient, address indexed newRecipient);

    modifier onlyOwner() {
        require(msg.sender == owner, "GembaERC20AdvancedFactory: not owner");
        _;
    }

    constructor(address owner_, address feeRecipient_, address voucherSigner_, address v2Factory_, address weth_)
        FeeVoucher(TYPE_ERC20_ADVANCED, voucherSigner_)
    {
        require(owner_ != address(0), "GembaERC20AdvancedFactory: zero owner");
        require(feeRecipient_ != address(0), "GembaERC20AdvancedFactory: zero fee recipient");
        require(v2Factory_ != address(0) && weth_ != address(0), "GembaERC20AdvancedFactory: zero venue");
        v2Factory = v2Factory_;
        weth = weth_;
        owner = owner_;
        feeRecipient = feeRecipient_;
    }

    function createToken(CreateParams calldata p, Voucher calldata voucher_, bytes calldata signature_)
        external payable nonReentrant returns (address)
    {
        // ===== CHECKS =====
        _redeemVoucher(voucher_, signature_);
        require(bytes(p.name).length > 0, "GembaERC20AdvancedFactory: empty name");
        require(bytes(p.symbol).length > 0, "GembaERC20AdvancedFactory: empty symbol");
        require(p.totalSupply > 0, "GembaERC20AdvancedFactory: zero supply");
        require(p.decimals <= 18, "GembaERC20AdvancedFactory: decimals exceeds 18");
        require(p.buyTax <= 500, "GembaERC20AdvancedFactory: buy tax exceeds 5%");
        require(p.sellTax <= 500, "GembaERC20AdvancedFactory: sell tax exceeds 5%");
        require(p.transferTax <= 500, "GembaERC20AdvancedFactory: transfer tax exceeds 5%");
        require(p.presaleAmount <= p.totalSupply, "GembaERC20AdvancedFactory: presale exceeds supply");
        // the guard caps are enforced again by the token itself

        // ===== EFFECTS =====
        GembaERC20Advanced token = new GembaERC20Advanced(
            AdvancedTokenParams({
                name: p.name,
                symbol: p.symbol,
                tokenDecimals: p.decimals,
                totalSupply: p.totalSupply,
                presaleAmount: p.presaleAmount,
                owner: msg.sender,
                taxReceiver: p.taxReceiver,
                buyTax: p.buyTax,
                sellTax: p.sellTax,
                transferTax: p.transferTax,
                taxOnBuy: p.taxOnBuy,
                taxOnSell: p.taxOnSell,
                taxOnTransfer: p.taxOnTransfer,
                antiBotDuration: p.antiBotDuration,
                antiBotMaxWalletBps: p.antiBotMaxWalletBps,
                antiBotSellBurnBps: p.antiBotSellBurnBps,
                v2Factory: v2Factory,
                weth: weth
            })
        );

        deployedContracts.push(address(token));
        emit ContractDeployed(address(token), msg.sender, p.name, p.symbol);

        _settleFee(feeRecipient, voucher_.feeWei);

        return address(token);
    }

    // ========== VIEW ==========

    function getDeployedContracts() external view returns (address[] memory) {
        return deployedContracts;
    }

    function getDeployedCount() external view returns (uint256) {
        return deployedContracts.length;
    }

    // ========== OWNER ==========

    function setOwner(address newOwner) external onlyOwner {
        require(newOwner != address(0), "GembaERC20AdvancedFactory: zero owner");
        emit OwnerChanged(owner, newOwner);
        owner = newOwner;
    }

    function setFeeRecipient(address newRecipient) external onlyOwner {
        require(newRecipient != address(0), "GembaERC20AdvancedFactory: zero recipient");
        emit FeeRecipientChanged(feeRecipient, newRecipient);
        feeRecipient = newRecipient;
    }

    function setVoucherSigner(address newSigner) external onlyOwner {
        _setVoucherSigner(newSigner);
    }
}
